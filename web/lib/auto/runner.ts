import "server-only";
// Sends the automatic notices. Runs inside the app's server (instrumentation.ts), so it needs no open page.
//
// What it must never do: send the same notice twice, or send from old or partial student data. So the students are
// asked for again right before sending, "sent" is written before the PC program gets the job, and after a crash or a
// lost connection nothing is tried again by itself.
import { upsertLocalUser } from "../auth";
import { isImageType } from "../attachments";
import { DAEMON_STATE_LABELS, DaemonError, getDaemonStatus, getSendResult, MAYBE_SENT, SEND_ERROR_LABELS, startSend, stopSend, type SendResult } from "../daemon";
import { db, transaction } from "../db";
import { addJobFiles, copyStoredFiles, insertJob, keepLastResults, loadSendPayload, markUnknown, saveSendResults } from "../jobs";
import { SPEED_PRESETS } from "../send-speed";
import { currentSnapshot, loadProblem, refreshSnapshot, snapshotProblem } from "../students";
import { isPaused, setStarting } from "./control";
import { addDays, RULE_INFO } from "./rules";
import { atTime, GRACE_MINUTES, localDate, localMinute, phaseOf, sendAtFor, LOOK_BACK_DAYS } from "./schedule";
import { audienceOf, dailyLimit, getRule, getRules, getRun, runsWith, sentToday, skippedNote, type Rule, type Run } from "./store";

const TICK_MS = 15_000;
/** The list on screen is at most this old; a failed try waits RETRY_MS. */
const REFRESH_MS = 10 * 60_000;
const RETRY_MS = 2 * 60_000;
const POLL_MS = 1500;
/** The PC program not answering this many times in a row during a send (at least a minute): stop waiting for results. */
const LOST_POLLS = 40;
/** This many failures in a row: something is wrong with KakaoTalk, not with the people. */
const MAX_FAILURES = 5;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const setRun = (id: number, status: Run["status"], note: string) => db.prepare("UPDATE auto_runs SET status = ?, note = ? WHERE id = ?").run(status, note, id);
/** Leaves a run somebody canceled (or is already sending) alone. */
const setPlanned = (id: number, status: Run["status"], note: string) =>
  db.prepare("UPDATE auto_runs SET status = ?, note = ? WHERE id = ? AND status = 'planned'").run(status, note, id).changes === 1;
const addRun = (rule: Rule, date: string, status: Run["status"], people: number, note: string, sendAt: number | null = null) =>
  db
    .prepare("INSERT INTO auto_runs (kind, run_date, status, people, note, send_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(kind, run_date) DO NOTHING")
    .run(rule.kind, date, status, people, note, sendAt);

let lastTry = 0;
/** Students fetched at most maxAge ago and fit for sending; otherwise why not (a failed try waits RETRY_MS). */
async function students(maxAge: number) {
  let snapshot = currentSnapshot();
  const age = snapshot ? Date.now() - snapshot.fetchedAt : Infinity;
  // A negative age: the clock was set back since.
  if (!snapshot || age < 0 || age >= maxAge) {
    if (Math.abs(Date.now() - lastTry) < RETRY_MS) return { snapshot: null, problem: loadProblem() || "오피스 응답을 기다리는 중" };
    lastTry = Date.now();
    try {
      snapshot = await refreshSnapshot();
      lastTry = 0;
    } catch {
      return { snapshot: null, problem: loadProblem() };
    }
  }
  const problem = snapshotProblem(snapshot);
  return problem ? { snapshot: null, problem } : { snapshot, problem: "" };
}

/** A notice that waited for a person and got none: its text is about a day that is over. */
const closeOldHeld = (today: string) =>
  db.prepare("UPDATE auto_runs SET status = 'missed', note = '하루 한도를 넘어 확인을 기다리다 날짜가 지나 보내지 않았습니다. 학생 화면에서 ‘오늘’, ‘내일’ 같은 말을 고쳐 직접 보내 주세요.' WHERE status = 'held' AND run_date < ?").run(today);

/** Adds today's runs (announced 5 minutes ahead) and marks the ones that were missed. */
async function plan(now: Date) {
  const today = localDate(now);
  closeOldHeld(today);
  const rules = getRules().filter((rule) => rule.enabledAt !== null);
  if (rules.length === 0) return;
  // Judged only with a fresh list: an old one says "nobody" for a day it does not know about yet.
  const { snapshot } = await students(REFRESH_MS);
  if (!snapshot) return; // tried again on a later tick; today's ends up "missed". The banner says why.

  for (const rule of rules) {
    for (let back = LOOK_BACK_DAYS; back >= 0; back--) {
      const date = addDays(today, -back);
      // Turned on after that day's time: from the next one on.
      if (rule.enabledAt! > atTime(date, rule.time).getTime()) continue;
      const phase = phaseOf(now, date, rule.time);
      if (phase === "early") continue;
      // "Nobody" is worked out again as long as it can still go out: the office may have new students since.
      const existing = getRun(rule.kind, date);
      if (existing && !(existing.status === "empty" && phase === "open")) continue;
      const { people, skipped } = audienceOf(rule, snapshot, date);
      const note = skippedNote(skipped.filter((person) => person.reason !== "sent"));
      if (existing) {
        if (people.length === 0) {
          if (existing.note !== note) setRun(existing.id, "empty", note);
          continue;
        }
        db.prepare("DELETE FROM auto_runs WHERE id = ? AND status = 'empty'").run(existing.id);
      }
      if (people.length === 0) addRun(rule, date, "empty", 0, note);
      else if (phase === "open") addRun(rule, date, "planned", people.length, note, sendAtFor(now, date, rule.time).getTime());
      else addRun(rule, date, "missed", people.length, ["정한 시간에 보내지 못했습니다(앱이 꺼져 있었거나 준비되지 않음)", note].filter(Boolean).join(", "));
    }
  }
}

/** Never after midnight: texts say "오늘" and "내일". */
const deadlineOf = (run: Run, rule: Rule) =>
  run.approved ? Math.min(run.sendAt! + GRACE_MINUTES * 60_000, atTime(addDays(run.date, 1), "00:00").getTime() - 1) : atTime(run.date, rule.time).getTime() + (GRACE_MINUTES + 10) * 60_000;

/** Sends one announced run. Anything that stops it before the PC program starts leaves it announced, to be tried again. */
async function send(run: Run) {
  if (isPaused()) return;
  const deadline = deadlineOf(run, getRule(run.kind));
  const later = (note: string) => {
    if (Date.now() > deadline) setPlanned(run.id, "missed", `${note} — 시간이 지나 보내지 않았습니다.`);
    else setPlanned(run.id, "planned", `${note} — 잠시 뒤 다시 해 봅니다.`);
  };
  if (Date.now() > deadline) return later("정한 시간에 준비되지 않았습니다");

  const { snapshot, problem } = await students(60_000);
  if (!snapshot) return later(problem);

  const daemon = await getDaemonStatus().catch(() => null);
  if (!daemon) return later("PC 프로그램이 응답하지 않습니다");
  if (daemon.status !== "Ready") return later(`카카오톡이 준비되지 않았습니다: ${DAEMON_STATE_LABELS[daemon.status] ?? daemon.status}`);
  if (daemon.kakao_account === "sandboxed") return later("기본 카카오톡이 꺼져 있고 샌드박스 카카오톡만 켜져 있습니다");
  const userId = upsertLocalUser();
  // A hand-made send may have ended with its results not stored yet; starting now would wipe them.
  if (!(await keepLastResults(userId))) return later("PC 프로그램이 응답하지 않습니다");

  // Read only now: the notice may have been changed or turned off while the checks above were waiting.
  const rule = getRule(run.kind);
  if (rule.enabledAt === null && !run.approved) return void setPlanned(run.id, "canceled", "자동발송을 꺼서 보내지 않았습니다.");
  if (rule.files.some((file) => (isImageType(file.mime) ? !daemon.images : !daemon.files))) return void setPlanned(run.id, "failed", "이 PC 프로그램은 첨부 파일을 보낼 수 없습니다.");

  const { people, skipped } = audienceOf(rule, snapshot, run.date, localMinute(new Date()));
  const skippedText = skippedNote(skipped.filter((person) => person.reason !== "sent"));
  if (people.length === 0) return void setPlanned(run.id, "empty", skippedText);
  const total = sentToday() + people.length;
  if (!run.approved && total > dailyLimit()) {
    return void setPlanned(run.id, "held", `오늘 보낼 사람이 ${total}명으로 하루 한도(${dailyLimit()}명)를 넘습니다. 확인하고 눌러야 나갑니다.`);
  }

  setStarting(true);
  let jobId: number | null = null;
  try {
    jobId = await start(run, rule, people, skippedText, userId, deadline);
  } finally {
    setStarting(false);
  }
  if (jobId !== null) await follow(run.id, userId, jobId, skippedText);
}

/** Claims the run and hands it to the PC program. The job to follow, or null when nothing went out. */
async function start(run: Run, rule: Rule, people: ReturnType<typeof audienceOf>["people"], skippedText: string, userId: number, deadline: number): Promise<number | null> {
  const jobId = transaction(() => {
    // Claimed here: nothing below runs for a run canceled while the checks before were waiting.
    if (isPaused() || !setPlanned(run.id, "sending", skippedText)) return null;
    const { id, recipientIds } = insertJob({
      status: "sending",
      userId,
      title: `[자동] ${RULE_INFO[rule.kind].label}`,
      honorific: rule.text,
      speed: SPEED_PRESETS.slow,
      imageFirst: rule.imageFirst,
      recipients: people.map((person) => ({ name: person.kakaoName, text: person.text, studentId: person.studentId })),
    });
    db.prepare("UPDATE auto_runs SET job_id = ?, people = ? WHERE id = ?").run(id, people.length, run.id);
    const mark = db.prepare("INSERT INTO auto_sends (notice_key, student_id, job_id, recipient_id) VALUES (?, ?, ?, ?)");
    people.forEach((person, index) => person.keys.forEach((key) => mark.run(key, person.studentId, id, recipientIds[index])));
    return id;
  });
  if (jobId === null) return null;

  /** Only when it is certain that nothing went out. */
  const undo = (status: Run["status"], note: string) => {
    transaction(() => {
      db.prepare("DELETE FROM auto_sends WHERE job_id = ?").run(jobId);
      db.prepare("UPDATE auto_runs SET job_id = NULL WHERE id = ?").run(run.id);
      db.prepare("DELETE FROM send_jobs WHERE id = ?").run(jobId);
      setRun(run.id, status, note);
    });
    return null;
  };

  let payload;
  try {
    addJobFiles(jobId, await copyStoredFiles(`job-${jobId}`, rule.files));
    const loaded = await loadSendPayload(userId, jobId);
    if (!loaded.ok) throw new Error(loaded.error);
    payload = loaded.payload;
  } catch (error) {
    console.error("auto: cannot prepare the job", error instanceof Error ? error.message : "");
    return undo("failed", "첨부 파일을 읽지 못해 보내지 않았습니다. 자동발송에서 파일을 다시 넣어 주세요.");
  }
  if (isPaused()) return undo("planned", "앱을 종료하는 중이라 보내지 않았습니다.");
  // The PC may have slept in the middle of this.
  if (Date.now() > deadline) return undo("missed", "시간이 지나 보내지 않았습니다.");

  try {
    await startSend(payload);
    return jobId;
  } catch (error) {
    // 400: it does not like the content (e.g. a broken photo); trying again would not help.
    if (error instanceof DaemonError && error.status === 400) return undo("failed", `${error.message} — 문구와 첨부 파일을 확인해 주세요.`);
    if (error instanceof DaemonError && error.refused) return undo("planned", `${error.message} — 잠시 뒤 다시 해 봅니다.`);
  }
  // No clear answer: the PC program may have started anyway. Its result list says which job it has; asked several
  // times, because it may still be reading the files.
  let others = 0;
  for (let i = 0; i < 5; i++) {
    await sleep(2000);
    const result = await getSendResult().catch(() => null);
    if (result?.job_id === jobId) return jobId;
    // 0 (Windows): it has run no job since it was started. It may have been started again after taking this one.
    if (result && result.job_id !== 0) others++;
  }
  if (others === 5) return undo("planned", "PC 프로그램이 받지 못했습니다 — 잠시 뒤 다시 해 봅니다.");
  finishUnknown(run.id, userId, jobId);
  return null;
}

/** Copies the PC program's results until it stops. */
async function follow(runId: number, userId: number, jobId: number, note: string) {
  let silent = 0; // counted, not timed: the PC may have slept in between
  let stopping = false;
  for (;;) {
    const result: SendResult | null = await getSendResult().catch(() => null);
    if (result && result.job_id !== jobId) return finishUnknown(runId, userId, jobId);
    if (result) {
      silent = 0;
      const finished = result.state !== "running";
      saveSendResults(userId, jobId, result.results, finished);
      if (finished) return finish(runId, jobId, note);
      const last = result.results.slice(-MAX_FAILURES);
      if (!stopping && last.length === MAX_FAILURES && last.every((item) => item.status === "failed")) {
        stopping = true;
        await stopSend().catch(() => (stopping = false));
      }
    } else if (++silent >= LOST_POLLS) return finishUnknown(runId, userId, jobId);
    await sleep(POLL_MS);
  }
}

/** Writes how a run ended. People who certainly got nothing become due again, for the "다시 보내기" button. */
function finish(runId: number, jobId: number, note: string) {
  const rows = db.prepare("SELECT id, status, error FROM send_job_recipients WHERE job_id = ?").all(jobId) as { id: number; status: string; error: string | null }[];
  const waiting = rows.filter((row) => row.status === "pending");
  const failed = rows.filter((row) => row.status === "failed");
  const reasons = new Map<string, number>();
  for (const { error } of failed) reasons.set(error ?? "send_failed", (reasons.get(error ?? "send_failed") ?? 0) + 1);
  const parts = [
    failed.length + waiting.length > 0 && `${rows.length}명 중 ${failed.length + waiting.length}명에게 보내지 못했습니다`,
    ...[...reasons].map(([error, count]) => `${SEND_ERROR_LABELS[error] ?? error} ${count}명`),
    waiting.length > 0 && `중간에 멈춰 남은 사람 ${waiting.length}명`,
    note,
  ].filter(Boolean);
  transaction(() => {
    const release = db.prepare("DELETE FROM auto_sends WHERE recipient_id = ?");
    for (const row of [...waiting, ...failed]) if (row.status === "pending" || !MAYBE_SENT.has(row.error ?? "")) release.run(row.id);
    // Left in the queue, its text could be sent from 발송 내역 days later, when it is no longer true.
    if (waiting.length > 0) db.prepare("UPDATE send_jobs SET status = 'canceled' WHERE id = ?").run(jobId);
    setRun(runId, failed.length + waiting.length > 0 ? "failed" : "done", parts.join(", "));
  });
}

/** The connection was lost mid-send: whoever has no result may or may not have got it. Never sent again by itself. */
function finishUnknown(runId: number, userId: number, jobId: number) {
  const left = markUnknown(userId, jobId);
  finish(runId, jobId, left > 0 ? "보내다가 끊겼습니다. 알 수 없는 사람은 채팅방에서 확인해 주세요" : "");
}

/** Runs cut off by closing the app. The PC program may still know how it ended. */
async function recover() {
  const userId = upsertLocalUser();
  for (const run of runsWith("sending")) {
    if (run.jobId === null) setRun(run.id, "failed", "보내기 전에 앱이 꺼졌습니다.");
    else await follow(run.id, userId, run.jobId, run.note);
  }
}

async function tick() {
  // Also keeps the student list on screen fresh when no notice is on.
  await students(REFRESH_MS);
  await plan(new Date());
  for (const run of runsWith("planned")) if (run.sendAt !== null && Date.now() >= run.sendAt) await send(run);
}

const global = globalThis as unknown as { ninetalkAuto?: boolean };

/** Only the desktop app starts it (NINETALK_AUTO=1): a development server must not message anybody. */
export function startAutoRunner() {
  if (process.env.NINETALK_AUTO !== "1" || global.ninetalkAuto) return;
  global.ninetalkAuto = true;
  void (async () => {
    let recovered = false;
    for (;;) {
      try {
        if (!recovered) {
          await recover();
          recovered = true;
        }
        await tick();
      } catch (error) {
        recovered = false; // a run may have been left "sending"
        console.error("auto: tick failed", error instanceof Error ? error.message : "unknown");
      }
      await sleep(TICK_MS);
    }
  })();
}
