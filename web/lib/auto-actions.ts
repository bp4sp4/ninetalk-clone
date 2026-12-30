"use server";

import { refresh } from "next/cache";
import { requireUser } from "./auth";
import type { ActionResult } from "./actions";
import { blankLeft, careBroken, isRuleKind, RULE_INFO, tokensFor, unknownTokens, type AdminPeriod, type RuleKind } from "./auto/rules";
import { atTime, isSendTime, localDate } from "./auto/schedule";
import { audienceOf, forgetEmptyRuns, getRule, getRun, getRules, leftSomeoneOut, MAX_TEXT, SKIP_LABELS, skippedNote, type Rule } from "./auto/store";
import { db, getSetting, setSetting, transaction } from "./db";
import { attachmentsProblem } from "./attachments";
import { filesOf, storeFiles } from "./jobs";
import { currentSnapshot } from "./students";

const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);

/**
 * Turned on, or moved, after today's time: today's does not go out by itself. Leaves a record with a button for it
 * instead of silence. True when there is somebody who should have got it.
 */
function noteTooLate(kind: RuleKind): boolean {
  const snapshot = currentSnapshot();
  const rule = getRule(kind);
  const today = localDate(new Date());
  if (!snapshot || rule.enabledAt === null || Date.now() <= atTime(today, rule.time).getTime() || getRun(kind, today)) return false;
  const { people, skipped } = audienceOf(rule, snapshot, today);
  const note = skippedNote(skipped.filter((person) => person.reason !== "sent"));
  if (people.length === 0 && !leftSomeoneOut(note)) return false;
  db.prepare("INSERT INTO auto_runs (kind, run_date, status, people, note) VALUES (?, ?, 'missed', ?, ?)").run(
    kind,
    today,
    people.length,
    ["오늘 보낼 시간이 지난 뒤에 켜서 보내지 않았습니다", note].filter(Boolean).join(", "),
  );
  return true;
}
const TOO_LATE = " 오늘 보낼 시간은 이미 지났습니다. 오늘 것도 보내려면 아래 기록에서 ‘지금 보내기’를 눌러 주세요.";

const needsPhone = (text: string) => text.includes("{담당자번호}") && !getSetting("sender_phone");
const NO_PHONE = "문구에 {담당자번호}가 있습니다. 아래 ‘문구에 들어가는 내 정보’에 번호를 먼저 넣어 주세요.";

/**
 * 출석 미달 reaches whoever 진도 0% was for and did not get it, e.g. because KakaoTalk was locked. Before it, it would
 * leave them to a notice that may never go out.
 */
function orderProblem(kind: RuleKind, time: string): string | null {
  if (kind !== "not_started" && kind !== "attendance") return null;
  const other = getRule(kind === "attendance" ? "not_started" : "attendance");
  if (other.enabledAt === null || (kind === "attendance" ? other.time <= time : time <= other.time)) return null;
  return `진도 0% 안내는 출석 미달 안내와 같은 시간이거나 더 일러야 합니다. 같은 학생에게 한 통만 보내기 위해서입니다. ${RULE_INFO[other.kind].label}의 시간은 ${other.time}입니다.`;
}

/** Saves a notice. keepFiles: names of the saved files to keep; the form's "files" are added. */
export async function saveRule(form: FormData): Promise<ActionResult> {
  await requireUser();
  const kind = form.get("kind");
  if (!isRuleKind(kind)) return { ok: false, error: "알 수 없는 규칙입니다." };
  const time = String(form.get("time") ?? "");
  const text = String(form.get("text") ?? "").replace(/\r\n?/g, "\n").trim(); // forms send \r\n
  let periods: AdminPeriod[];
  try {
    periods = (JSON.parse(String(form.get("periods") ?? "[]")) as AdminPeriod[])
      .map(({ date, from, to, docs }) => ({ date: String(date), from: String(from), to: String(to), docs: String(docs) }))
      .sort((a, b) => a.date.localeCompare(b.date));
  } catch {
    return { ok: false, error: "날짜를 확인해 주세요." };
  }
  const kept = new Set(form.getAll("keepFiles").map(String));
  if (!isSendTime(time)) return { ok: false, error: "보내는 시간은 08:00~20:59 안에서 정해 주세요." };
  if (kind === "exam_absent") {
    // It goes out on the exam's last day, which closes in the afternoon.
    const closing = (currentSnapshot()?.courses ?? [])
      .flatMap(({ semester }) => [semester.midEnd, semester.finalEnd])
      .flatMap((end) => (end && end.slice(11, 16) !== "00:00" ? [end.slice(11, 16)] : []))
      .sort()[0];
    if (closing && time >= closing) return { ok: false, error: `시험이 ${closing}에 끝납니다. 그보다 이른 시간으로 정해 주세요.` };
  }
  if (!text) return { ok: false, error: "문구를 넣어 주세요." };
  if (text.length > MAX_TEXT) return { ok: false, error: `문구는 ${MAX_TEXT}자까지입니다.` };
  const unknown = unknownTokens(text, tokensFor(kind));
  if (unknown.length > 0) return { ok: false, error: `이 안내에서 채울 수 없는 표시가 있습니다: ${unknown.join(" ")}` };
  if (careBroken(text)) return { ok: false, error: "{올케어반 시작}과 {올케어반 끝}을 짝을 맞춰 넣어 주세요." };
  const blank = blankLeft(text);
  if (blank) return { ok: false, error: `문구에 아직 채우지 않은 자리(${blank})가 있습니다.` };
  if (periods.length > 12 || new Set(periods.map((period) => period.date)).size !== periods.length) return { ok: false, error: "보내는 날짜가 겹칩니다." };
  for (const { date, from, to, docs } of periods) {
    if (![date, from, to, docs].every(isDate)) return { ok: false, error: "보내는 날, 신청 시작, 신청 마감, 서류 마감을 모두 넣어 주세요." };
    if (from > to || date > to || docs < from) return { ok: false, error: `${date}에 보낼 안내의 신청 기간을 확인해 주세요. 날짜 순서가 맞지 않습니다.` };
  }

  const before = getRule(kind);
  if (before.enabledAt !== null && needsPhone(text)) return { ok: false, error: NO_PHONE };
  const order = before.enabledAt !== null && orderProblem(kind, time);
  if (order) return { ok: false, error: order };
  const { files, problem } = filesOf(form);
  const keep = before.files.filter((file) => kept.has(file.path));
  const total = problem ?? attachmentsProblem([...keep.map((file) => ({ name: file.file_name, type: file.mime, size: file.size })), ...files]);
  if (total) return { ok: false, error: total };
  const stored = await storeFiles(`rule-${kind}-${Date.now()}`, files);

  transaction(() => {
    db.prepare(
      `INSERT INTO auto_rules (kind, send_time, text, image_first, dates) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(kind) DO UPDATE SET send_time = excluded.send_time, text = excluded.text, image_first = excluded.image_first, dates = excluded.dates`,
    ).run(kind, time, text, form.get("imageFirst") === "on" ? 1 : 0, JSON.stringify(periods));
    db.prepare("DELETE FROM auto_rule_files WHERE kind = ?").run(kind);
    const insert = db.prepare("INSERT INTO auto_rule_files (kind, file_name, mime, size, path) VALUES (?, ?, ?, ?, ?)");
    for (const file of [...keep, ...stored]) insert.run(kind, file.file_name, file.mime, file.size, file.path);
    // A changed time counts from now on: today's earlier time is not a "missed" run.
    if (before.enabledAt !== null && before.time !== time) {
      db.prepare("UPDATE auto_rules SET enabled_at = ? WHERE kind = ?").run(Date.now(), kind);
      db.prepare("DELETE FROM auto_runs WHERE kind = ? AND run_date = ? AND status = 'planned'").run(kind, localDate(new Date()));
    }
    forgetEmptyRuns();
  });
  const late = before.time !== time && noteTooLate(kind);
  refresh();
  return { ok: true, message: `${RULE_INFO[kind].label} 저장했습니다.${late ? TOO_LATE : ""}` };
}

const TURNED_OFF = "자동발송을 꺼서 보내지 않았습니다.";

function enableProblem(rule: Rule): string | null {
  if (!currentSnapshot()) return "담당 학생을 아직 불러오지 못했습니다. 학생 카톡 화면을 먼저 확인해 주세요.";
  if (!rule.saved) return "문구를 확인하고 저장한 뒤 켜 주세요.";
  if (rule.kind === "admin" && rule.periods.length === 0) return "보낼 날짜와 신청 기간을 먼저 넣어 주세요.";
  if (needsPhone(rule.text)) return NO_PHONE;
  return orderProblem(rule.kind, rule.time);
}
/** Why the notice cannot be turned on, or null: said before it is asked whether to. */
export async function whyNotOn(kind: RuleKind): Promise<string | null> {
  await requireUser();
  return isRuleKind(kind) ? enableProblem(getRule(kind)) : "알 수 없는 규칙입니다.";
}

export async function setRuleEnabled(kind: string, enabled: boolean): Promise<ActionResult> {
  await requireUser();
  if (!isRuleKind(kind)) return { ok: false, error: "알 수 없는 규칙입니다." };
  const rule = getRule(kind);
  const problem = enabled ? enableProblem(rule) : null;
  if (problem) return { ok: false, error: problem };
  transaction(() => {
    db.prepare("UPDATE auto_rules SET enabled_at = ? WHERE kind = ?").run(enabled ? (rule.enabledAt ?? Date.now()) : null, kind);
    if (!enabled) db.prepare("UPDATE auto_runs SET status = 'canceled', note = ? WHERE kind = ? AND status = 'planned'").run(TURNED_OFF, kind);
    else {
      // On again: what was only canceled by turning it off is due again.
      db.prepare("DELETE FROM auto_runs WHERE kind = ? AND run_date = ? AND status = 'canceled' AND note = ? AND job_id IS NULL").run(kind, localDate(new Date()), TURNED_OFF);
      forgetEmptyRuns();
      setSetting("auto_off_reason", "");
    }
  });
  const late = enabled && noteTooLate(kind);
  refresh();
  return { ok: true, message: `${RULE_INFO[kind].label} 자동발송을 ${enabled ? "켰습니다" : "껐습니다"}.${late ? TOO_LATE : ""}` };
}

/** The name and number that {담당자} and {담당자번호} stand for. An empty name means the SD site's. */
export async function saveSender(name: string, phone: string): Promise<ActionResult> {
  await requireUser();
  if (name.trim().length > 30 || /[{}\n]/.test(name)) return { ok: false, error: "이름은 30자까지입니다." };
  if (phone.trim() && !/^[\d][\d-]{7,14}$/.test(phone.trim())) return { ok: false, error: "전화번호를 확인해 주세요. 예: 010-1234-5678" };
  if (!phone.trim() && getRules().some((rule) => rule.enabledAt !== null && rule.text.includes("{담당자번호}"))) {
    return { ok: false, error: "켜져 있는 안내의 문구에 {담당자번호}가 있어 번호를 비울 수 없습니다." };
  }
  // The SD site's own name is not kept: it may be changed there.
  setSetting("sender_name", name.trim() === currentSnapshot()?.manager ? "" : name.trim());
  setSetting("sender_phone", phone.trim());
  refresh();
  return { ok: true, message: "저장했습니다." };
}

/** Only the number, from a page that writes by hand. */
export async function savePhone(phone: string): Promise<ActionResult> {
  if (!String(phone).trim()) return { ok: false, error: "전화번호를 적어 주세요. 예: 010-1234-5678" };
  return saveSender(getSetting("sender_name") ?? "", String(phone));
}

export async function saveDailyLimit(limit: number): Promise<ActionResult> {
  await requireUser();
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) return { ok: false, error: "하루 한도는 1~500명 사이로 정해 주세요." };
  setSetting("auto_limit", String(limit));
  refresh();
  return { ok: true, message: `하루 한도를 ${limit}명으로 정했습니다.` };
}

export type Preview = { people: { name: string; kakaoName: string; allCare: boolean; text: string }[]; skipped: { name: string; reason: string }[] };

/** Who would get the saved notice on a day, with the students as last loaded. Sends nothing. */
export async function previewRule(kind: string, date: string): Promise<Preview | null> {
  await requireUser();
  const snapshot = currentSnapshot();
  if (!isRuleKind(kind) || !isDate(date) || !snapshot) return null;
  const { people, skipped } = audienceOf(getRule(kind), snapshot, date);
  return {
    people: people.map(({ name, kakaoName, allCare, text }) => ({ name, kakaoName, allCare, text })),
    skipped: skipped.map(({ name, reason, detail }) => ({ name, reason: detail ? `${SKIP_LABELS[reason]} (${detail})` : SKIP_LABELS[reason] })),
  };
}

/**
 * Today's notice again, for whoever has not got it yet (lib/auto/runner.ts never sends one twice to a student).
 * Older ones have texts like "내일부터 시험" that are no longer true.
 */
export async function approveRun(id: number): Promise<ActionResult> {
  await requireUser();
  const { changes } = db
    .prepare("UPDATE auto_runs SET status = 'planned', approved = 1, send_at = ?, note = '' WHERE id = ? AND run_date = ? AND status NOT IN ('planned', 'sending')")
    .run(Date.now(), id, localDate(new Date()));
  refresh();
  return changes ? { ok: true, message: "곧 보냅니다. 보내는 동안 카카오톡은 건드리지 마세요." } : { ok: false, error: "오늘 안내만 다시 보낼 수 있습니다. 지난 안내는 학생 화면에서 ‘오늘’, ‘내일’ 같은 말을 고쳐 직접 보내 주세요." };
}
