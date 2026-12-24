import "server-only";
import { IMAGE_TYPES, OLD_MAX_ATTACHMENTS } from "./attachments";
import { db } from "./db";
import { requireUser } from "./auth";
import { MAYBE_SENT } from "./daemon";
import { MESSAGE_BREAK } from "./message";

export type SenderType = "Honorific" | "TalkDown";

export type Friend = {
  id: number;
  name: string;
  senderType: SenderType;
  memo: string;
  /** Also the group around a subgroup they are in. */
  groupIds: number[];
  duplicateCount: number;
};

export type Group = {
  id: number;
  name: string;
  /** With the group around it: "가망 › 1월". */
  label: string;
  /** The group this one is a subgroup of. */
  parentId: number | null;
  /** With everybody in its subgroups. */
  memberCount: number;
};

export type JobSummary = {
  id: number;
  title: string;
  memo: string;
  status: "queued" | "sending" | "done" | "canceled";
  total: number;
  sent: number;
  failed: number;
  /** All attachments (photos and files). */
  fileCount: number;
  /** Attachments that are not photos (sent as KakaoTalk files). */
  documentCount: number;
  /** Only PC programs with "multi" in /status can send it: several messages, more files than before, or somebody by the student's name. */
  multi: boolean;
  createdAt: string;
};

type FriendRow = {
  id: number;
  name: string;
  sender_type: SenderType;
  memo: string;
  group_ids: string | null;
  dup: number;
};

// Every exported reader resolves the session itself, so callers cannot ask for another user's data.

export async function getFriends(): Promise<Friend[]> {
  const user = await requireUser();
  const rows = db
    .prepare(
      `SELECT f.id, f.name, f.sender_type, f.memo,
              (SELECT group_concat(gm.group_id) FROM group_members gm WHERE gm.friend_id = f.id) AS group_ids,
              (SELECT count(*) FROM friends d WHERE d.user_id = f.user_id AND d.name = f.name) AS dup
       FROM friends f WHERE f.user_id = ? ORDER BY f.name COLLATE NOCASE, f.id`,
    )
    .all(user.id) as FriendRow[];
  const outer = new Map(
    (db.prepare("SELECT id, parent_id FROM groups WHERE user_id = ? AND parent_id IS NOT NULL").all(user.id) as { id: number; parent_id: number }[]).map((row) => [row.id, row.parent_id]),
  );
  const withOuter = (ids: number[]) => [...new Set(ids.flatMap((id) => (outer.has(id) ? [outer.get(id)!, id] : [id])))];

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    senderType: row.sender_type,
    memo: row.memo,
    groupIds: row.group_ids ? withOuter(row.group_ids.split(",").map(Number)) : [],
    duplicateCount: row.dup,
  }));
}

/** The day (YYYY-MM-DD) of the last message made here for somebody; unsure: it failed in a way that may still have reached them. */
export type LastSent = { day: string; unsure: boolean };

/** By KakaoTalk name. */
export async function getLastSent(): Promise<Record<string, LastSent>> {
  const user = await requireUser();
  const maybe = [...MAYBE_SENT];
  const rows = db
    .prepare(
      // With one max(), SQLite takes the other columns from the row that has it.
      `SELECT r.name, r.status, date(max(j.created_at), 'localtime') AS day FROM send_job_recipients r JOIN send_jobs j ON j.id = r.job_id
       WHERE j.user_id = ? AND (r.status = 'sent' OR (r.status = 'failed' AND r.error IN (${maybe.map(() => "?").join(",")}))) GROUP BY r.name`,
    )
    .all(user.id, ...maybe) as { name: string; status: string; day: string }[];
  return Object.fromEntries(rows.map(({ name, status, day }) => [name, { day, unsure: status === "failed" }]));
}

/** Each group is followed by its subgroups. */
export async function getGroups(): Promise<Group[]> {
  const user = await requireUser();
  const rows = db
    .prepare(
      `SELECT g.id, g.name, g.parent_id, p.name AS parent_name,
              (SELECT count(DISTINCT m.friend_id) FROM group_members m JOIN groups c ON c.id = m.group_id WHERE g.id IN (c.id, c.parent_id)) AS member_count
       FROM groups g LEFT JOIN groups p ON p.id = g.parent_id WHERE g.user_id = ?
       ORDER BY coalesce(p.sort_order, g.sort_order), coalesce(p.id, g.id), p.id IS NOT NULL, g.sort_order, g.id`,
    )
    .all(user.id) as { id: number; name: string; parent_id: number | null; parent_name: string | null; member_count: number }[];

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    label: row.parent_name === null ? row.name : `${row.parent_name} › ${row.name}`,
    parentId: row.parent_id,
    memberCount: row.member_count,
  }));
}

/** files: photos and files kept with it, in send order; their bytes come from /api/saved-file. */
export type SavedText = { id: number; label: string; text: string; imageFirst: boolean; files: { id: number; name: string; mime: string }[] };

export async function getSavedTexts(): Promise<SavedText[]> {
  const user = await requireUser();
  const rows = db.prepare("SELECT id, label, text, image_first FROM saved_texts WHERE user_id = ? ORDER BY id").all(user.id) as { id: number; label: string; text: string; image_first: number }[];
  const files = db
    .prepare("SELECT f.id, f.text_id, f.file_name, f.mime FROM saved_text_files f JOIN saved_texts t ON t.id = f.text_id WHERE t.user_id = ? ORDER BY f.id")
    .all(user.id) as { id: number; text_id: number; file_name: string; mime: string }[];
  return rows.map(({ id, label, text, image_first }) => ({
    id,
    label,
    text,
    imageFirst: image_first === 1,
    files: files.filter((file) => file.text_id === id).map((file) => ({ id: file.id, name: file.file_name, mime: file.mime })),
  }));
}

/** The newest requests; with a query, those whose text, memo or receivers contain it. */
export async function getJobs(query = "", limit = 50): Promise<JobSummary[]> {
  const user = await requireUser();
  const like = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
  const rows = db
    .prepare(
      `SELECT j.id, j.title, j.memo, j.status, j.created_at,
              (SELECT count(*) FROM send_job_recipients r WHERE r.job_id = j.id) AS total,
              (SELECT count(*) FROM send_job_recipients r WHERE r.job_id = j.id AND r.status = 'sent') AS sent,
              (SELECT count(*) FROM send_job_recipients r WHERE r.job_id = j.id AND r.status = 'failed') AS failed,
              (SELECT count(*) FROM send_job_files f WHERE f.job_id = j.id) AS file_count,
              (SELECT count(*) FROM send_job_files f WHERE f.job_id = j.id
                 AND f.mime NOT IN (${[...IMAGE_TYPES].map((type) => `'${type}'`).join(", ")})) AS document_count,
              EXISTS (SELECT 1 FROM send_job_recipients r WHERE r.job_id = j.id AND (r.by_name = 1 OR instr(r.text, ?) > 0)) AS multi
       FROM send_jobs j
       WHERE j.user_id = ? AND (? = '' OR j.memo LIKE ? ESCAPE '\\'
         OR EXISTS (SELECT 1 FROM send_job_recipients r WHERE r.job_id = j.id AND (r.name LIKE ? ESCAPE '\\' OR r.text LIKE ? ESCAPE '\\')))
       ORDER BY j.id DESC LIMIT ?`,
    )
    .all(MESSAGE_BREAK, user.id, query, like, like, like, limit) as {
    id: number;
    title: string;
    memo: string;
    status: JobSummary["status"];
    created_at: string;
    total: number;
    sent: number;
    failed: number;
    file_count: number;
    document_count: number;
    multi: number;
  }[];

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    memo: row.memo,
    status: row.status,
    total: row.total,
    sent: row.sent,
    failed: row.failed,
    fileCount: row.file_count,
    documentCount: row.document_count,
    multi: row.multi === 1 || row.file_count > OLD_MAX_ATTACHMENTS,
    createdAt: row.created_at,
  }));
}

export async function getStats() {
  const user = await requireUser();
  const count = (sql: string) => (db.prepare(sql).get(user.id) as { n: number }).n;
  return {
    friends: count("SELECT count(*) AS n FROM friends WHERE user_id = ?"),
    groups: count("SELECT count(*) AS n FROM groups WHERE user_id = ?"),
    queuedJobs: count("SELECT count(*) AS n FROM send_jobs WHERE user_id = ? AND status = 'queued'"),
    sentMessages: count(
      `SELECT count(*) AS n FROM send_job_recipients r JOIN send_jobs j ON j.id = r.job_id
       WHERE j.user_id = ? AND r.status = 'sent'`,
    ),
  };
}
