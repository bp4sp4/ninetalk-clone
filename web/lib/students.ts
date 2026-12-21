import "server-only";
// The token owner's students on this PC: the office's last answer, and which KakaoTalk friend each one is.
import { MAYBE_SENT } from "./daemon";
import { db, getSetting, setSetting, transaction } from "./db";
import { fetchStudents, OFFICE_ORIGIN, OfficeError, TOKEN_MARK } from "./office";
import { nameDoubts, type Payer } from "./payers";
import { careOf } from "./auto/rules";
import { parseSnapshot, type Course, type Snapshot } from "./sd/types";

export type StoredSnapshot = Snapshot & { fetchedAt: number };

/** The office gets the list every 10 minutes; older than this, nothing is sent on its own. */
const STALE_MS = 60 * 60_000;
/** Difference between this PC's clock and the office's that stops automatic sending. */
const MAX_CLOCK_SKEW_MS = 10 * 60_000;

const store = globalThis as unknown as { ninetalkSnapshot?: StoredSnapshot | null; ninetalkLoading?: Promise<StoredSnapshot> | null; ninetalkProblem?: string };

export function currentSnapshot(): StoredSnapshot | null {
  if (store.ninetalkSnapshot !== undefined) return store.ninetalkSnapshot;
  const row = db.prepare("SELECT fetched_at, body FROM sd_snapshot WHERE id = 1").get() as { fetched_at: number; body: string } | undefined;
  const parsed = row && getSetting("sd_token_mark") === TOKEN_MARK ? parseSnapshot(JSON.parse(row.body)) : null;
  return (store.ninetalkSnapshot = parsed && row ? { ...parsed, fetchedAt: row.fetched_at } : null);
}
/** Why the last try to load the students failed, or "". */
export const loadProblem = () => store.ninetalkProblem ?? "";

/** Why these students must not be used for sending without a person, or "". */
export function snapshotProblem(snapshot: StoredSnapshot): string {
  if (Math.abs(snapshot.now - snapshot.fetchedAt) > MAX_CLOCK_SKEW_MS) return "이 PC의 시계가 맞지 않습니다";
  if (new Date().getTimezoneOffset() !== -540) return "이 PC의 시간대가 한국이 아닙니다";
  if (Date.now() - snapshot.syncedAt > STALE_MS) return "학생 정보가 한 시간 넘게 새로 들어오지 않았습니다. 오피스 관리자에게 알려 주세요";
  return "";
}

/**
 * Another office (a test one) or another staff member: what was tied to the previous one must not be used for this one.
 * Links too: they say which friend in the previous person's KakaoTalk a student is.
 */
function changeOwner(snapshot: Snapshot) {
  const owner = `${OFFICE_ORIGIN} ${snapshot.managerId}`;
  const before = getSetting("sd_owner");
  if (before === owner) return;
  transaction(() => {
    if (before && db.prepare("SELECT 1 FROM auto_rules WHERE enabled_at IS NOT NULL").get()) {
      setSetting("auto_off_reason", "담당자 연결이 바뀌어 자동발송을 모두 껐습니다. 문구와 받는 학생을 확인하고 다시 켜 주세요");
    }
    // Runs too: an approved one would go out even with the notice off, and one already sent today would hide this
    // person's own. Who got what stays in auto_sends. The name and number in the texts are the previous person's.
    db.exec("UPDATE auto_rules SET enabled_at = NULL; DELETE FROM auto_runs; DELETE FROM student_links; DELETE FROM settings WHERE key IN ('sender_name', 'sender_phone')");
    // Not sent yet, so for the previous person's friends: the same name may be somebody else in this KakaoTalk.
    if (before) db.exec("UPDATE send_jobs SET status = 'canceled' WHERE status = 'queued'");
    // Student numbers of another site mean other people.
    if (before?.split(" ")[0] !== OFFICE_ORIGIN) db.exec("DELETE FROM student_auto_off; DELETE FROM student_all_care; DELETE FROM auto_sends; UPDATE send_job_recipients SET student_id = NULL");
    setSetting("sd_owner", owner);
  });
}

/** Asks the office again; callers at the same time share one request. */
export function refreshSnapshot(): Promise<StoredSnapshot> {
  return (store.ninetalkLoading ??= (async () => {
    try {
      const { snapshot, body } = await fetchStudents();
      changeOwner(snapshot);
      const fetchedAt = Date.now();
      db.prepare(
        "INSERT INTO sd_snapshot (id, fetched_at, body) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET fetched_at = excluded.fetched_at, body = excluded.body",
      ).run(fetchedAt, body);
      setSetting("sd_token_mark", TOKEN_MARK);
      store.ninetalkProblem = "";
      return (store.ninetalkSnapshot = { ...snapshot, fetchedAt });
    } catch (error) {
      store.ninetalkProblem = error instanceof OfficeError ? error.message : "학생 정보를 불러오지 못했습니다.";
      if (error instanceof OfficeError && error.kind === "none") {
        db.exec("DELETE FROM sd_snapshot");
        store.ninetalkSnapshot = null;
      }
      throw error;
    }
  })().finally(() => {
    store.ninetalkLoading = null;
  }));
}

/** The office gets new payments every 10 minutes; nothing else asks it again while no notice is on. */
const PAYERS_AGE_MS = 10 * 60_000;
const PAYERS_WAIT_MS = 8_000;

/** Who paid, asked again when the list is old; what is known when the office is slow. undefined: this PC has no office. */
export async function freshPayers(): Promise<Payer[] | null | undefined> {
  if (!OFFICE_ORIGIN) return undefined;
  const stored = currentSnapshot();
  if (!stored?.payers || Date.now() - stored.fetchedAt > PAYERS_AGE_MS) {
    await Promise.race([refreshSnapshot().catch(() => null), new Promise((resolve) => setTimeout(resolve, PAYERS_WAIT_MS))]);
  }
  return currentSnapshot()?.payers ?? null;
}

/** student id -> KakaoTalk friend name */
export const studentLinks = () =>
  new Map((db.prepare("SELECT student_id, kakao_name FROM student_links").all() as { student_id: number; kakao_name: string }[]).map((row) => [row.student_id, row.kakao_name]));
/** The students of these courses in 올케어반: from the SD site's 보훈 coupons, or marked by hand where it says nothing. */
export const allCareStudents = (courses: readonly Course[]) =>
  careOf(courses, new Set((db.prepare("SELECT student_id FROM student_all_care").all() as { student_id: number }[]).map((row) => row.student_id)));
/** Tells why a student without a KakaoTalk name must not be looked up by name (nameDoubts), as things stand now. */
export function doubtsNow(userId: number) {
  const snapshot = currentSnapshot();
  const friends = db.prepare("SELECT name FROM friends WHERE user_id = ?").all(userId) as { name: string }[];
  return nameDoubts((snapshot?.courses ?? []).map((course) => ({ id: course.studentId, name: course.name })), studentLinks(), friends.map((friend) => friend.name), snapshot?.payers ?? []);
}
/**
 * Why not to write to somebody again without a look: they got something from this app today, or are about to.
 * names: by KakaoTalk name; students: by id, whatever name was used then; byName: student names that were looked up.
 */
export function messagedToday(): { names: Map<string, string>; students: Map<number, string>; byName: Map<string, string> } {
  const rows = db
    .prepare(
      `SELECT r.name, r.student_id, r.by_name, r.status, r.error, date(j.created_at, 'localtime') = date('now', 'localtime') AS today
       FROM send_job_recipients r JOIN send_jobs j ON j.id = r.job_id
       WHERE (r.status = 'pending' AND j.status IN ('queued', 'sending')) OR (r.status != 'pending' AND j.created_at >= datetime('now', '-2 days'))`,
    )
    .all() as { name: string; student_id: number | null; by_name: number; status: string; error: string | null; today: number }[];
  const [names, byName, students] = [new Map<string, string>(), new Map<string, string>(), new Map<number, string>()];
  const put = <Key>(map: Map<Key, string>, key: Key, why: string, first: boolean) => void ((first || !map.has(key)) && map.set(key, why));
  for (const row of rows) {
    const why =
      row.status === "pending" ? "발송 대기 중" : !row.today ? null : row.status === "sent" ? "오늘 보냄" : row.status === "failed" && MAYBE_SENT.has(row.error ?? "") ? "갔는지 확인 필요" : null;
    if (!why) continue;
    const waiting = row.status === "pending";
    put(names, row.name, why, waiting);
    if (row.by_name) put(byName, row.name, why, waiting);
    if (row.student_id !== null) put(students, row.student_id, why, waiting);
  }
  return { names, students, byName };
}
export const autoOffStudents = () =>
  new Set((db.prepare("SELECT student_id FROM student_auto_off").all() as { student_id: number }[]).map((row) => row.student_id));
