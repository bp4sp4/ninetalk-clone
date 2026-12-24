import "server-only";
// Rules, runs and who would get a notice, from the database.
import { db, getSetting } from "../db";
import type { StoredFile } from "../jobs";
import { allCareStudents, autoOffStudents, studentLinks } from "../students";
import type { Snapshot } from "../sd/types";
import { atTime, localDate, phaseOf } from "./schedule";
import { addDays, commonValues, examOver, fillTemplate, forStudent, RULE_INFO, RULE_KINDS, studentSemester, takenByOther, targetsOn, tokenValues, type AdminPeriod, type RuleKind } from "./rules";

export type Rule = { kind: RuleKind; /** Looked over and saved once: only then it can be turned on. */ saved: boolean; enabledAt: number | null; time: string; text: string; imageFirst: boolean; periods: AdminPeriod[]; files: StoredFile[] };
export type RunStatus = "planned" | "sending" | "done" | "empty" | "held" | "missed" | "canceled" | "failed";
export type Run = { id: number; kind: RuleKind; date: string; status: RunStatus; sendAt: number | null; approved: boolean; people: number; note: string; jobId: number | null };

export const MAX_TEXT = 3000;
export const DEFAULT_LIMIT = 50;
/** More people than this in one day wait for a person to press the button. */
export const dailyLimit = () => Number(getSetting("auto_limit")) || DEFAULT_LIMIT;

export function getRules(): Rule[] {
  const rows = db.prepare("SELECT kind, enabled_at, send_time, text, image_first, dates FROM auto_rules").all() as {
    kind: string;
    enabled_at: number | null;
    send_time: string;
    text: string;
    image_first: number;
    dates: string;
  }[];
  const files = db.prepare("SELECT kind, file_name, mime, size, path FROM auto_rule_files ORDER BY id").all() as (StoredFile & { kind: string })[];
  return RULE_KINDS.map((kind) => {
    const row = rows.find((item) => item.kind === kind);
    return {
      kind,
      saved: row !== undefined,
      enabledAt: row?.enabled_at ?? null,
      time: row?.send_time ?? RULE_INFO[kind].defaultTime,
      text: row?.text ?? RULE_INFO[kind].draft,
      imageFirst: row?.image_first === 1,
      periods: row ? (JSON.parse(row.dates) as AdminPeriod[]) : [],
      files: files.filter((file) => file.kind === kind).map(({ file_name, mime, size, path }) => ({ file_name, mime, size, path })),
    };
  });
}
export const getRule = (kind: RuleKind) => getRules().find((rule) => rule.kind === kind)!;

/** Who the texts are from. The name is the SD site's unless changed here. */
export const getSender = (managerName: string) => ({ name: getSetting("sender_name") || managerName, phone: getSetting("sender_phone") ?? "" });

type RunRow = { id: number; kind: RuleKind; run_date: string; status: RunStatus; send_at: number | null; approved: number; people: number; note: string; job_id: number | null };
const toRun = (row: RunRow): Run => ({
  id: row.id,
  kind: row.kind,
  date: row.run_date,
  status: row.status,
  sendAt: row.send_at,
  approved: row.approved === 1,
  people: row.people,
  note: row.note,
  jobId: row.job_id,
});

export const getRun = (kind: RuleKind, date: string): Run | null => {
  const row = db.prepare("SELECT * FROM auto_runs WHERE kind = ? AND run_date = ?").get(kind, date) as RunRow | undefined;
  return row ? toRun(row) : null;
};
/**
 * Today's "nobody" may be wrong after a link, time or text changed: it is worked out again on the next tick. Not one
 * somebody pressed the button for: after the notice's time it would not come back, and its button would be gone.
 */
export const forgetEmptyRuns = () => void db.prepare("DELETE FROM auto_runs WHERE run_date = ? AND status = 'empty' AND approved = 0").run(localDate(new Date()));

/** People automatic notices were handed over for today; the daily limit counts them. */
export const sentToday = (): number =>
  (
    db
      .prepare(
        `SELECT count(*) AS people FROM send_job_recipients
         WHERE job_id IN (SELECT job_id FROM auto_sends)
           AND job_id IN (SELECT id FROM send_jobs WHERE date(created_at, 'localtime') = date('now', 'localtime'))
           AND status != 'pending'`,
      )
      .get() as { people: number }
  ).people;

/** Days on which nobody was due are left out. */
export const recentRuns = (limit = 30): Run[] =>
  (db.prepare("SELECT * FROM auto_runs WHERE status != 'empty' OR note != '' ORDER BY run_date DESC, id DESC LIMIT ?").all(limit) as RunRow[]).map(toRun);
export const runsWith = (status: RunStatus): Run[] =>
  (db.prepare("SELECT * FROM auto_runs WHERE status = ? ORDER BY send_at, id").all(status) as RunRow[]).map(toRun);

export type SkipReason = "other_notice" | "unlinked" | "off" | "sent" | "unsure" | "no_value" | "too_long" | "no_text" | "over";
export const SKIP_LABELS: Record<SkipReason, string> = {
  other_notice: "같은 날 다른 안내(진도 0%·출석 미달)에서 보냄",
  unlinked: "카톡 이름 연결 안 됨",
  off: "자동발송 제외",
  sent: "이미 보냄",
  unsure: "갔는지 몰라 채팅방 확인 필요",
  no_value: "문구에 넣을 값 없음",
  too_long: "문구가 3000자 넘음",
  no_text: "올케어반이 아니라 보낼 내용 없음",
  over: "시험이 이미 끝남",
};
export type Audience = {
  people: { studentId: number; name: string; kakaoName: string; allCare: boolean; keys: string[]; text: string }[];
  skipped: { studentId: number; name: string; reason: SkipReason; detail?: string }[];
};

/** The rule is on and that day's run is still to come (or under way): not missed, canceled or over. */
function willStillRun(rule: Rule, date: string): boolean {
  if (rule.enabledAt === null || rule.enabledAt > atTime(date, rule.time).getTime()) return false;
  const run = getRun(rule.kind, date);
  return !run || ["planned", "sending", "held"].includes(run.status);
}

/**
 * Who of the notice's students gets the other of 진도 0% and 출석 미달 instead. 출석 미달 never goes first (orderProblem
 * in lib/auto-actions.ts), so it still reaches whoever the 진도 0% notice should have and did not.
 */
function leftToOther(rule: Rule, courses: Snapshot["courses"], date: string): Set<string> {
  if (rule.kind === "attendance" && willStillRun(getRule("not_started"), date)) return takenByOther(rule.kind, courses, date);
  if (rule.kind === "not_started" && getRule("attendance").enabledAt !== null && getRun("attendance", date)?.status !== "canceled") return takenByOther(rule.kind, courses, date);
  return new Set();
}

/** Students who get an automatic notice later today, with its time: a message by hand could say the same twice. */
export function dueToday(snapshot: Snapshot, now: Date): Map<number, string> {
  const today = localDate(now);
  const due = new Map<number, string>();
  for (const rule of getRules()) {
    if (!willStillRun(rule, today) || (!getRun(rule.kind, today) && phaseOf(now, today, rule.time) === "missed")) continue;
    for (const { studentId } of audienceOf(rule, snapshot, today).people) if (!due.has(studentId) || rule.time < due.get(studentId)!) due.set(studentId, rule.time);
  }
  return due;
}

export type Coming = { kind: RuleKind; date: string; time: string; people: number; /** Left out because there is no KakaoTalk name. */ unlinked: number };
/** What goes out by itself in the rest of today and tomorrow, with the students as they are now. */
export function comingRuns(snapshot: Snapshot, now: Date): Coming[] {
  const today = localDate(now);
  return [today, addDays(today, 1)].flatMap((date) =>
    getRules()
      .filter((rule) => willStillRun(rule, date) && (date !== today || getRun(rule.kind, date) !== null || phaseOf(now, date, rule.time) !== "missed"))
      .map((rule) => {
        const { people, skipped } = audienceOf(rule, snapshot, date);
        return { kind: rule.kind, date, time: rule.time, people: people.length, unlinked: skipped.filter((person) => person.reason === "unlinked").length };
      })
      .filter((item) => item.people > 0 || item.unlinked > 0)
      .sort((a, b) => a.time.localeCompare(b.time)),
  );
}

/**
 * Who gets the notice on a day with the students as given, and who does not and why. now ("YYYY-MM-DD HH:MM"): it is
 * about to go out, so nobody is told to take an exam that has just closed.
 */
export function audienceOf(rule: Rule, { courses, manager: managerName }: Pick<Snapshot, "courses" | "manager">, date: string, now?: string): Audience {
  const links = studentLinks();
  const off = autoOffStudents();
  const allCare = allCareStudents(courses);
  // unsure: it failed in a way that may still have reached the person (MAYBE_SENT in lib/daemon.ts).
  const sent = db.prepare(
    "SELECT r.status = 'failed' AS unsure FROM auto_sends s LEFT JOIN send_job_recipients r ON r.id = s.recipient_id WHERE s.notice_key = ? AND s.student_id = ?",
  );
  const audience: Audience = { people: [], skipped: [] };
  const common = commonValues(getSender(managerName), rule.periods.find((period) => period.date === date));
  const other = leftToOther(rule, courses, date);
  for (const target of targetsOn(rule.kind, courses, date, rule.periods.map((period) => period.date))) {
    const { studentId, name } = target;
    const skip = (reason: SkipReason, detail?: string) => audience.skipped.push({ studentId, name, reason, detail });
    // Two notices can meet on one day (e.g. exams of two semesters); only the part not sent yet goes out.
    const keys = target.keys.filter((key) => !sent.get(key, studentId));
    const kakaoName = links.get(studentId);
    if (keys.length === 0) skip(target.keys.some((key) => (sent.get(key, studentId) as { unsure: number | null }).unsure === 1) ? "unsure" : "sent");
    else if (other.has(studentSemester(target.matches[0].course))) skip("other_notice");
    else if (off.has(studentId)) skip("off");
    else if (!kakaoName) skip("unlinked");
    else if (now && rule.kind === "exam_absent" && target.matches.every((match) => examOver(match, now))) skip("over");
    else {
      const { text, missing } = fillTemplate(forStudent(rule.text, allCare.has(studentId)), tokenValues(name, target.matches.filter((match) => keys.includes(match.key)), common));
      // Exams of two semesters on the same days: one message when the text does not tell them apart.
      const same = audience.people.find((person) => person.studentId === studentId && person.text === text);
      if (missing.length > 0) skip("no_value", missing.join(" "));
      else if (text.length > MAX_TEXT) skip("too_long");
      else if (!text.trim()) skip("no_text"); // not the files alone: they belong to the text
      else if (same) same.keys.push(...keys);
      else audience.people.push({ studentId, name, kakaoName, allCare: allCare.has(studentId), keys, text });
    }
  }
  return audience;
}

/** The note says somebody who should have got the notice did not, for a reason the user can fix. */
export const leftSomeoneOut = (note: string) => (["unlinked", "unsure", "no_value", "too_long", "over"] as const).some((reason) => note.includes(SKIP_LABELS[reason]));

/** "카톡 이름 연결 안 됨 3명, 이미 보냄 1명" */
export function skippedNote(skipped: Audience["skipped"]): string {
  const counts = new Map<SkipReason, number>();
  for (const { reason } of skipped) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return [...counts].map(([reason, count]) => `${SKIP_LABELS[reason]} ${count}명`).join(", ");
}
