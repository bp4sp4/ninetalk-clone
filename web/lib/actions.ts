"use server";

import { refresh } from "next/cache";
import { isImageType } from "./attachments";
import { ask, endAsked, isPaused } from "./auto/control";
import { addFound, dismissDoubtful, getFriendWatch, setWatchGroup, setWatchOn } from "./auto/friends";
import { requireUser } from "./auth";
import { db, setSetting, transaction } from "./db";
import { joinGroup, leaveGroup, mergeFriend, registerFriends, renameFriend } from "./friends-store";
import { AUTO_TITLE, certainlyNot } from "./daemon";
import { addJobFiles, closeLostJob, copyStoredFiles, filesOf, insertJob, keepLastResults, loadSendPayload, removeStoredFiles, saveSendResults, storeFiles, type SendPayload, type StoredFile } from "./jobs";
import { localMode } from "./local-mode";
import { fillVia } from "./leads";
import { MESSAGE_BREAK, messagesProblem, NAME_TOKEN, renderMessage, splitMessages } from "./message";
import { vias } from "./office-leads";
import { isStudent, tieStudents } from "./student-links";
import { doubtsNow } from "./students";
import { SPEED_PRESETS, customSettingError, isSpeedPreset, type SendMode, type SpeedSetting } from "./send-speed";
import { getJobs, type JobSummary, type SenderType } from "./data";
import { callName } from "./payers";

/** `id`: the row an action created, when the caller needs it (e.g. the new send job). */
export type ActionResult = { ok: true; message?: string; id?: number } | { ok: false; error: string };

const MAX_NAME_LENGTH = 50;
const MAX_GROUP_NAME = 30;
const MAX_FRIENDS_PER_IMPORT = 5000;

const isSenderType = (value: unknown): value is SenderType => value === "Honorific" || value === "TalkDown";

/** Keeps only ids of rows in `table` that belong to the user. */
function ownedIds(table: "friends" | "groups", userId: number, ids: number[]): number[] {
  const unique = [...new Set(ids.filter(Number.isInteger))];
  if (unique.length === 0) return [];
  const placeholders = unique.map(() => "?").join(",");
  const rows = db
    .prepare(`SELECT id FROM ${table} WHERE user_id = ? AND id IN (${placeholders})`)
    .all(userId, ...unique) as { id: number }[];
  return rows.map((row) => row.id);
}

// ---------- friends ----------

export async function addFriends(names: string[], senderType: SenderType, groupId?: number): Promise<ActionResult> {
  const user = await requireUser();
  if (!isSenderType(senderType)) return { ok: false, error: "말투 값이 올바르지 않습니다." };

  const cleaned = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
  if (cleaned.length === 0) return { ok: false, error: "추가할 이름을 입력하세요." };
  if (cleaned.length > MAX_FRIENDS_PER_IMPORT) return { ok: false, error: `한 번에 ${MAX_FRIENDS_PER_IMPORT}명까지 추가할 수 있습니다.` };
  const tooLong = cleaned.find((name) => name.length > MAX_NAME_LENGTH);
  if (tooLong) return { ok: false, error: `이름이 너무 깁니다: ${tooLong.slice(0, 20)}…` };

  const targetGroup = groupId ? ownedIds("groups", user.id, [groupId])[0] : undefined;
  if (groupId && !targetGroup) return { ok: false, error: "그룹을 찾을 수 없습니다." };

  const { added, joined } = transaction(() => registerFriends(user.id, cleaned, senderType, targetGroup));

  refresh();
  const skipped = cleaned.length - added.length;
  if (targetGroup) {
    const parts = [added.length > 0 && `새로 등록 ${added.length}명`, joined > 0 && `이미 등록된 친구 ${joined}명`].filter(Boolean);
    return { ok: true, message: parts.length > 0 ? `그룹에 넣었습니다: ${parts.join(", ")}` : "모두 이미 이 그룹에 있습니다." };
  }
  return { ok: true, message: `${added.length}명 추가${skipped ? `, 이미 있는 이름 ${skipped}명은 건너뜀` : ""}` };
}

export async function updateFriend(id: number, fields: { name?: string; senderType?: SenderType; memo?: string }): Promise<ActionResult> {
  const user = await requireUser();
  if (ownedIds("friends", user.id, [id]).length === 0) return { ok: false, error: "친구를 찾을 수 없습니다." };

  if (fields.name !== undefined) {
    const name = fields.name.trim();
    if (!name || name.length > MAX_NAME_LENGTH) return { ok: false, error: "이름은 1~50자로 입력하세요." };
    transaction(() => renameFriend(id, name));
  }
  if (fields.senderType !== undefined) {
    if (!isSenderType(fields.senderType)) return { ok: false, error: "말투 값이 올바르지 않습니다." };
    db.prepare("UPDATE friends SET sender_type = ? WHERE id = ?").run(fields.senderType, id);
  }
  if (fields.memo !== undefined) {
    db.prepare("UPDATE friends SET memo = ? WHERE id = ?").run(fields.memo.slice(0, 200), id);
  }
  refresh();
  return { ok: true };
}

export async function setFriendsSenderType(ids: number[], senderType: SenderType): Promise<ActionResult> {
  const user = await requireUser();
  if (!isSenderType(senderType)) return { ok: false, error: "말투 값이 올바르지 않습니다." };
  const owned = ownedIds("friends", user.id, ids);
  transaction(() => {
    const update = db.prepare("UPDATE friends SET sender_type = ? WHERE id = ?");
    for (const id of owned) update.run(senderType, id);
  });
  refresh();
  return { ok: true, message: `${owned.length}명의 말투를 변경했습니다.` };
}

export async function deleteFriends(ids: number[]): Promise<ActionResult> {
  const user = await requireUser();
  const owned = ownedIds("friends", user.id, ids);
  transaction(() => {
    const remove = db.prepare("DELETE FROM friends WHERE id = ?");
    for (const id of owned) remove.run(id);
  });
  refresh();
  return { ok: true, message: `${owned.length}명을 삭제했습니다.` };
}

/** Automatic adding of new KakaoTalk friends (auto/friends.ts). */
export async function setFriendWatch(on: boolean, groupId: number | null): Promise<ActionResult> {
  const user = await requireUser();
  if (groupId !== null && ownedIds("groups", user.id, [groupId]).length === 0) return { ok: false, error: "그룹을 찾을 수 없습니다." };
  setWatchGroup(groupId);
  setWatchOn(on === true);
  refresh();
  return { ok: true };
}

/** "지금 찾기": the watcher reads the friends right away (go), or stops reading them. */
export async function checkNewFriends(go: boolean): Promise<ActionResult> {
  await requireUser();
  if (go && !getFriendWatch().on) return { ok: false, error: "먼저 ‘자동으로 찾아 넣기’를 켜 주세요." };
  if (go && isPaused()) return { ok: false, error: "지금은 확인할 수 없습니다. 잠시 뒤 다시 눌러 주세요." };
  if (go) ask();
  else endAsked();
  refresh();
  return { ok: true };
}

/** A name shown while the friends are still being read. */
export async function addFoundFriend(name: string): Promise<ActionResult> {
  const user = await requireUser();
  if (!addFound(user.id, String(name))) return { ok: false, error: "읽기가 끝나 목록이 바뀌었습니다. 추가됐는지 아래에서 확인해 주세요." };
  refresh();
  return { ok: true };
}

export async function dismissNewFriends(): Promise<ActionResult> {
  await requireUser();
  dismissDoubtful();
  refresh();
  return { ok: true };
}

// ---------- groups ----------

const groupRow = (id: number) => db.prepare("SELECT id, name, parent_id, sort_order FROM groups WHERE id = ?").get(id) as { id: number; name: string; parent_id: number | null; sort_order: number };
/** "가망 › 1월" */
const groupLabel = (id: number) => {
  const { name, parent_id } = groupRow(id);
  return parent_id === null ? name : `${groupRow(parent_id).name} › ${name}`;
};
/** The first characters of a name, without half an emoji at the end. */
const cut = (name: string, length: number) => name.slice(0, Math.max(0, length)).replace(/[\ud800-\udbff]$/, "").trim();
/** Names used in one place: at the top (null) or inside one group. */
const namesIn = (userId: number, parentId: number | null) =>
  new Set((db.prepare("SELECT name FROM groups WHERE user_id = ? AND parent_id IS ?").all(userId, parentId) as { name: string }[]).map((row) => row.name));

/** Adds groups by name, or subgroups of the group `parentId`; `id` is the first new one. */
export async function createGroups(names: string[], parentId: number | null = null): Promise<ActionResult> {
  const user = await requireUser();
  const wanted = Array.isArray(names) ? [...new Set(names.map((name) => String(name).trim()))] : [];
  if (wanted.length === 0 || wanted.length > 20 || wanted.some((name) => !name || name.length > MAX_GROUP_NAME)) return { ok: false, error: "그룹 이름은 1~30자로 입력하세요." };
  if (parentId !== null && ownedIds("groups", user.id, [parentId]).length === 0) return { ok: false, error: "그룹을 찾을 수 없습니다." };
  if (parentId !== null && groupRow(parentId).parent_id !== null) return { ok: false, error: "소그룹 안에는 그룹을 더 만들 수 없습니다." };
  const taken = namesIn(user.id, parentId);
  const fresh = wanted.filter((name) => !taken.has(name));
  if (fresh.length === 0) return { ok: false, error: `‘${wanted[0]}’ 그룹이 이미 있습니다.` };

  let first: number | undefined;
  transaction(() => {
    let { n } = db.prepare("SELECT coalesce(max(sort_order), -1) + 1 AS n FROM groups WHERE user_id = ?").get(user.id) as { n: number };
    const insert = db.prepare("INSERT INTO groups (user_id, name, sort_order, parent_id) VALUES (?, ?, ?, ?) RETURNING id");
    for (const name of fresh) {
      const { id } = insert.get(user.id, name, n++, parentId) as { id: number };
      first ??= id;
    }
  });
  refresh();
  return { ok: true, id: first };
}

export async function renameGroup(id: number, name: string): Promise<ActionResult> {
  const user = await requireUser();
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > MAX_GROUP_NAME) return { ok: false, error: "그룹 이름은 1~30자로 입력하세요." };
  if (ownedIds("groups", user.id, [id]).length === 0) return { ok: false, error: "그룹을 찾을 수 없습니다." };
  const group = groupRow(id);
  if (group.name !== trimmed && namesIn(user.id, group.parent_id).has(trimmed)) return { ok: false, error: `‘${trimmed}’ 그룹이 이미 있습니다.` };
  db.prepare("UPDATE groups SET name = ? WHERE id = ?").run(trimmed, id);
  refresh();
  return { ok: true };
}

/** The people of a subgroup stay in the group around it; the subgroups of a group stay as groups of their own. */
export async function deleteGroup(id: number): Promise<ActionResult> {
  const user = await requireUser();
  if (ownedIds("groups", user.id, [id]).length === 0) return { ok: false, error: "그룹을 찾을 수 없습니다." };
  const group = groupRow(id);
  let message = "그룹을 삭제했습니다. 친구는 남아 있습니다.";
  transaction(() => {
    // A new group may get this id again.
    if (getFriendWatch().groupId === id) setWatchGroup(group.parent_id);
    if (group.parent_id !== null) {
      const members = (db.prepare("SELECT friend_id FROM group_members WHERE group_id = ?").all(id) as { friend_id: number }[]).map((row) => row.friend_id);
      db.prepare("DELETE FROM groups WHERE id = ?").run(id);
      joinGroup(group.parent_id, members);
      message = `소그룹을 삭제했습니다. 사람들은 ‘${groupRow(group.parent_id).name}’ 그룹에 남아 있습니다.`;
      return;
    }
    const inside = db.prepare("SELECT id, name FROM groups WHERE parent_id = ? ORDER BY sort_order, id").all(id) as { id: number; name: string }[];
    const top = (db.prepare("SELECT id FROM groups WHERE user_id = ? AND parent_id IS NULL ORDER BY sort_order, id").all(user.id) as { id: number }[]).map((row) => row.id);
    db.prepare("DELETE FROM groups WHERE id = ?").run(id); // parent_id of those inside becomes NULL
    const taken = new Set((db.prepare("SELECT name FROM groups WHERE user_id = ? AND parent_id IS NULL AND id NOT IN (SELECT value FROM json_each(?))").all(user.id, JSON.stringify(inside.map((row) => row.id))) as { name: string }[]).map((row) => row.name));
    const lift = db.prepare("UPDATE groups SET name = ? WHERE id = ?");
    for (const item of inside) {
      // "1월" of "가망" next to another "1월": "가망 1월".
      let name = item.name;
      for (let n = 1; taken.has(name); n++) {
        // Too long together, the outer name gives way: the other one tells them apart.
        const own = n > 1 ? `${cut(item.name, MAX_GROUP_NAME - 4)} ${n}` : item.name;
        name = `${cut(group.name, MAX_GROUP_NAME - own.length - 1)} ${own}`.trim();
      }
      taken.add(name);
      lift.run(name, item.id);
    }
    // In their order, where the group was.
    const place = db.prepare("UPDATE groups SET sort_order = ? WHERE id = ?");
    top.splice(top.indexOf(id), 1, ...inside.map((row) => row.id));
    top.forEach((groupId, position) => place.run(position, groupId));
    if (inside.length > 0) message = `그룹을 삭제했습니다. 안에 있던 소그룹 ${inside.length}개는 따로 남아 있습니다.`;
  });
  refresh();
  return { ok: true, message };
}

/** Up or down among the groups at the top, or among the subgroups of one group. */
export async function moveGroup(id: number, direction: "up" | "down"): Promise<ActionResult> {
  const user = await requireUser();
  if (ownedIds("groups", user.id, [id]).length === 0) return { ok: true };
  const order = db.prepare("SELECT id FROM groups WHERE user_id = ? AND parent_id IS ? ORDER BY sort_order, id").all(user.id, groupRow(id).parent_id) as { id: number }[];
  const index = order.findIndex((row) => row.id === id);
  const swapWith = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || swapWith < 0 || swapWith >= order.length) return { ok: true };

  [order[index], order[swapWith]] = [order[swapWith], order[index]];
  transaction(() => {
    const update = db.prepare("UPDATE groups SET sort_order = ? WHERE id = ?");
    order.forEach((row, position) => update.run(position, row.id));
  });
  refresh();
  return { ok: true };
}

export async function addToGroup(groupId: number, friendIds: number[]): Promise<ActionResult> {
  const user = await requireUser();
  if (ownedIds("groups", user.id, [groupId]).length === 0) return { ok: false, error: "그룹을 찾을 수 없습니다." };
  const owned = ownedIds("friends", user.id, friendIds);
  transaction(() => joinGroup(groupId, owned));
  refresh();
  return { ok: true, message: `${owned.length}명을 ‘${groupLabel(groupId)}’ 그룹에 넣었습니다.` };
}

/** Out of one group (and its subgroups) and into another in one step: a lead that got further. */
export async function moveToGroup(fromId: number, toId: number, friendIds: number[]): Promise<ActionResult> {
  const user = await requireUser();
  if (fromId === toId || ownedIds("groups", user.id, [fromId, toId]).length !== 2) return { ok: false, error: "그룹을 찾을 수 없습니다." };
  const owned = ownedIds("friends", user.id, friendIds);
  transaction(() => {
    leaveGroup(fromId, owned);
    joinGroup(toId, owned);
  });
  refresh();
  return { ok: true, message: `${owned.length}명을 ‘${groupLabel(toId)}’ 그룹으로 옮겼습니다.` };
}

/** Out of a subgroup they stay in the group around it. */
export async function removeFromGroup(groupId: number, friendIds: number[]): Promise<ActionResult> {
  const user = await requireUser();
  if (ownedIds("groups", user.id, [groupId]).length === 0) return { ok: false, error: "그룹을 찾을 수 없습니다." };
  // Somebody who is not in it any more (another window) must not turn up in the group around it.
  const members = new Set((db.prepare("SELECT m.friend_id FROM group_members m JOIN groups g ON g.id = m.group_id WHERE ? IN (g.id, g.parent_id)").all(groupId) as { friend_id: number }[]).map((row) => row.friend_id));
  const owned = ownedIds("friends", user.id, friendIds).filter((id) => members.has(id));
  const { name, parent_id: parent } = groupRow(groupId);
  if (owned.length === 0) {
    refresh();
    return { ok: true, message: `이미 ‘${name}’ 그룹에서 빠져 있습니다.` };
  }
  transaction(() => {
    leaveGroup(groupId, owned);
    if (parent !== null) joinGroup(parent, owned);
  });
  refresh();
  return { ok: true, message: parent === null ? `${owned.length}명을 그룹에서 뺐습니다.` : `${owned.length}명을 ‘${name}’에서 뺐습니다. ‘${groupRow(parent).name}’ 그룹에는 남아 있습니다.` };
}

// ---------- saved texts ----------

const filesOfText = (textId: number) => db.prepare("SELECT path FROM saved_text_files WHERE text_id = ?").all(textId) as { path: string }[];

/** Keeps a text and its photos and files under a name; what had that name is replaced. Form: label, text, imageFirst, files. */
export async function saveText(form: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const name = String(form.get("label") ?? "").trim();
  // May be several messages: they are kept as one text (lib/message.ts).
  const messages = splitMessages(String(form.get("text") ?? ""));
  const body = messages.join(MESSAGE_BREAK);
  const { files, problem: badFiles } = filesOf(form);
  if (!name || name.length > 20) return { ok: false, error: "문구 이름은 1~20자로 적어 주세요." };
  const problem = messages.length > 0 ? messagesProblem(messages) : files.length === 0 ? "저장할 문구나 사진을 넣어 주세요." : null;
  if (problem ?? badFiles) return { ok: false, error: (problem ?? badFiles)! };
  const { n } = db.prepare("SELECT count(*) AS n FROM saved_texts WHERE user_id = ? AND label != ?").get(user.id, name) as { n: number };
  if (n >= 50) return { ok: false, error: "문구는 50개까지 저장할 수 있습니다. 안 쓰는 문구를 지워 주세요." };
  const stored = await storeFiles(`text-${Date.now()}`, files);
  const { id, old } = transaction(() => {
    const { id } = db
      .prepare(
        `INSERT INTO saved_texts (user_id, label, text, image_first) VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id, label) DO UPDATE SET text = excluded.text, image_first = excluded.image_first RETURNING id`,
      )
      .get(user.id, name, body, form.get("imageFirst") === "on" ? 1 : 0) as { id: number };
    const before = filesOfText(id);
    db.prepare("DELETE FROM saved_text_files WHERE text_id = ?").run(id);
    const insert = db.prepare("INSERT INTO saved_text_files (text_id, file_name, mime, size, path) VALUES (?, ?, ?, ?, ?)");
    for (const file of stored) insert.run(id, file.file_name, file.mime, file.size, file.path);
    return { id, old: before };
  });
  await removeStoredFiles(old);
  refresh();
  return { ok: true, id, message: `‘${name}’ 문구를 저장했습니다.${stored.length > 0 ? ` 사진·파일 ${stored.length}개도 함께 저장했습니다.` : ""}` };
}

export async function deleteText(id: number): Promise<ActionResult> {
  const user = await requireUser();
  if (!db.prepare("SELECT 1 FROM saved_texts WHERE id = ? AND user_id = ?").get(id, user.id)) return { ok: true };
  const files = filesOfText(id);
  db.prepare("DELETE FROM saved_texts WHERE id = ?").run(id); // its rows in saved_text_files go with it
  await removeStoredFiles(files);
  refresh();
  return { ok: true };
}

// ---------- send history ----------

export async function findJobs(query: string): Promise<JobSummary[]> {
  return getJobs(String(query).trim().slice(0, 50));
}

export async function setJobMemo(id: number, memo: string): Promise<ActionResult> {
  const user = await requireUser();
  db.prepare("UPDATE send_jobs SET memo = ? WHERE id = ? AND user_id = ?").run(String(memo).trim().slice(0, 200), id, user.id);
  refresh();
  return { ok: true };
}

export type SentTo = {
  id: number;
  /** The friend's name now: it may have been corrected since. */
  name: string;
  /** The name at that time; the text may hold it. */
  nameThen: string;
  friendId: number | null;
  studentId: number | null;
  /** One message or several (lib/message.ts). */
  text: string;
  /** Looked up in KakaoTalk by the student's name, and still without a KakaoTalk name. */
  byName: boolean;
  status: "pending" | "sent" | "failed";
  error: string | null;
  /** The same message went out to them in another request or under another name, or may have. */
  again: boolean;
};

/** The receivers of a request with each one's text. */
export async function getJobPeople(jobId: number): Promise<SentTo[]> {
  const user = await requireUser();
  return peopleOf(user.id, jobId);
}

function peopleOf(userId: number, jobId: number): SentTo[] {
  const rows = db
    .prepare(
      `SELECT r.id, coalesce(l.kakao_name, f.name, r.name) AS name, r.name AS nameThen,
              coalesce(f.id, (SELECT min(x.id) FROM friends x WHERE x.user_id = j.user_id AND x.name = coalesce(l.kakao_name, r.name))) AS friendId, r.student_id AS studentId,
              r.text, r.status, r.error, (r.by_name AND l.kakao_name IS NULL) AS byName
       FROM send_job_recipients r JOIN send_jobs j ON j.id = r.job_id LEFT JOIN friends f ON f.id = r.friend_id LEFT JOIN student_links l ON l.student_id = r.student_id
       WHERE r.job_id = ? AND j.user_id = ? ORDER BY r.id`,
    )
    .all(jobId, userId) as (Omit<SentTo, "again" | "byName"> & { byName: number })[];
  // Any other request, not only later ones: one made before this one may have been sent after it. Much older ones are
  // a text that is sent again every term, say.
  const elsewhere = sameAs(
    userId,
    "j.id != ? AND r.status != 'pending' AND (j.id > ? OR j.created_at >= datetime((SELECT created_at FROM send_jobs WHERE id = ?), '-3 days'))",
    [jobId, jobId, jobId],
    (row) => !certainlyNot(row),
  );
  const files = filesKey(jobId);
  // One person can be in a request twice, under an old name and the right one: what got there counts for both.
  const got = new Set(rows.filter((row) => !certainlyNot(row)).flatMap((row) => [row.name, row.nameThen]));
  return rows.map((row) => {
    const { id, name, nameThen, friendId, studentId, text, status, error, byName } = row;
    const twice = certainlyNot(row) && (got.has(name) || got.has(nameThen));
    return {
      id, name, nameThen, friendId, studentId, text, status, error, byName: byName === 1,
      again: twice || elsewhere.has(messageKey(name, text, files)) || elsewhere.has(messageKey(nameThen, text, files)),
    };
  });
}

/** What tells two messages to one person apart. Without a text it is the photos and files. */
const messageKey = (name: string, text: string, files: string) => JSON.stringify([name, text.trim() || files]);
const FILES = "(SELECT group_concat(file_name || ':' || size, '|') FROM (SELECT file_name, size FROM send_job_files WHERE job_id = j.id ORDER BY id))";
const filesKey = (jobId: number) => (db.prepare(`SELECT ${FILES} AS files FROM send_jobs j WHERE j.id = ?`).get(jobId) as { files: string | null }).files ?? "";

/** The messages of other requests under this condition. */
function sameAs(userId: number, where: string, values: number[], keep: (row: { status: string; error: string | null }) => boolean = () => true): Set<string> {
  const rows = db
    .prepare(`SELECT r.name, r.text, r.status, r.error, CASE WHEN trim(r.text) = '' THEN ${FILES} END AS files FROM send_job_recipients r JOIN send_jobs j ON j.id = r.job_id WHERE j.user_id = ? AND ${where}`)
    .all(userId, ...values) as { name: string; text: string; status: string; error: string | null; files: string | null }[];
  return new Set(rows.filter(keep).map((row) => messageKey(row.name, row.text, row.files ?? "")));
}

/** Is there another friend of this name already? Asked before two become one. */
export async function isOtherFriend(recipientId: number, name: string): Promise<boolean> {
  const user = await requireUser();
  const person = recipientOf(user.id, recipientId);
  if (!person || person.name === name.trim()) return false;
  const friend = friendToRename(user.id, person);
  return friend !== null && db.prepare("SELECT 1 FROM friends WHERE user_id = ? AND name = ? AND id != ?").get(user.id, name.trim(), friend) !== undefined;
}

/** The friend the message is for now. Not one who happens to have the bare name a student was looked up by: that may be somebody else. */
function friendToRename(userId: number, { byName, name, friendId }: SentTo): number | null {
  if (byName) return null;
  return (db.prepare("SELECT id FROM friends WHERE user_id = ? AND name = ? ORDER BY id = ? DESC, id LIMIT 1").get(userId, name, friendId) as { id: number } | undefined)?.id ?? null;
}

function recipientOf(userId: number, recipientId: number): SentTo | undefined {
  const row = db.prepare("SELECT r.job_id FROM send_job_recipients r JOIN send_jobs j ON j.id = r.job_id WHERE r.id = ? AND j.user_id = ?").get(Number(recipientId), userId) as { job_id: number } | undefined;
  return row && peopleOf(userId, row.job_id).find((person) => person.id === Number(recipientId));
}

/** What somebody who did not get a message is really called in KakaoTalk. From then on everything goes to that name. */
export async function correctName(recipientId: number, kakaoName: string, /** The user said that a friend of this name is the same person. */ same: boolean): Promise<ActionResult> {
  const user = await requireUser();
  const name = String(kakaoName).trim();
  if (!name || name.length > MAX_NAME_LENGTH) return { ok: false, error: "이름은 1~50자로 입력하세요." };
  const person = recipientOf(user.id, recipientId);
  if (!person) return { ok: false, error: "받는 사람을 찾을 수 없습니다. 다시 열어 주세요." };
  if (person.name === name && !person.byName) return { ok: false, error: "지금 이름과 같습니다. 카카오톡에 보이는 이름과 한 글자씩 비교해 주세요." };
  const { studentId } = person;
  if (studentId !== null && !isStudent(studentId)) return { ok: false, error: "학생 정보가 바뀌었습니다. 새로 불러온 뒤 다시 해 주세요." };
  const id = friendToRename(user.id, person);
  const others = id === null ? [] : (db.prepare("SELECT id FROM friends WHERE user_id = ? AND name = ? AND id != ?").all(user.id, name, id) as { id: number }[]);
  if (others.length > 0 && same !== true) return { ok: false, error: "그사이 같은 이름의 카톡 친구가 생겼습니다. 다시 눌러 주세요." };
  const refused = transaction(() => {
    // The student first: it is refused when the name is another student's, and then nothing is changed.
    const taken = studentId === null ? [] : tieStudents([{ studentId, kakaoName: name }]);
    if (taken.length > 0) return taken[0];
    if (id !== null) {
      renameFriend(id, name, true); // asked before, when another name is in it (name-fix.tsx)
      for (const other of others) mergeFriend(id, other.id);
    } else registerFriends(user.id, [name], "Honorific");
    const friend = db.prepare("SELECT min(id) AS id FROM friends WHERE user_id = ? AND name = ?").get(user.id, name) as { id: number };
    db.prepare("UPDATE send_job_recipients SET friend_id = ? WHERE id = ?").run(friend.id, person.id);
    return null;
  });
  refresh();
  return refused ? { ok: false, error: refused } : { ok: true };
}

/** A new request with the same texts and files, to everybody or only to those who certainly did not get it. It is sent from 발송 내역 after a confirm. */
export async function resendJob(jobId: number, who: "all" | "missed"): Promise<ActionResult> {
  const user = await requireUser();
  const job = db.prepare("SELECT title, honorific_text, talkdown_text, image_first, interval_ms, split_send_count, send_mode, status, created_at FROM send_jobs WHERE id = ? AND user_id = ?").get(jobId, user.id) as
    | { title: string; honorific_text: string; talkdown_text: string; image_first: number; interval_ms: number | null; split_send_count: number | null; send_mode: SendMode | null; status: string; created_at: string }
    | undefined;
  if (!job) return { ok: false, error: "발송 요청을 찾을 수 없습니다." };
  if (job.status === "queued" || job.status === "sending") return { ok: false, error: "아직 끝나지 않은 발송입니다." };
  // The automatic notices keep their own record of who got what and would send it to the same people again.
  if (job.title.startsWith(AUTO_TITLE)) return { ok: false, error: "자동발송으로 나간 카톡입니다. 두 번 가지 않게 ‘자동발송’ 화면에서 다시 보내거나, ‘문구 새로 쓰기’로 보내 주세요." };
  const people = peopleOf(user.id, jobId).filter((person) => who === "all" || (certainlyNot(person) && !person.again));
  const recipients = people.filter((person, index) => people.findIndex((other) => other.name === person.name) === index);
  if (recipients.length === 0) return { ok: false, error: "다시 보낼 사람이 없습니다." };
  const doubt = doubtsNow(user.id);
  for (const person of recipients) {
    const why = person.byName ? doubt({ id: person.studentId ?? 0, name: person.name }) : null;
    if (why) return { ok: false, error: `${person.name}님: ${why}` };
  }
  // A student's text says the student's own name, whatever the friend is called.
  const renamed = recipients.filter((person) => person.studentId === null && person.name !== person.nameThen && person.text.includes(callName(person.nameThen)) && callName(person.nameThen) !== callName(person.name));
  if (renamed.length > 0) return { ok: false, error: `그사이 이름을 고친 사람이 ${renamed.length}명 있어(${renamed[0].name}) 문구에 옛 이름이 남습니다. ‘문구 새로 쓰기’로 보내 주세요.` };
  // Pressed twice, or an earlier one was made and not sent yet: the same text would go out twice.
  const queued = sameAs(user.id, "j.status IN ('queued', 'sending') AND r.status = 'pending'", []);
  const sentFiles = filesKey(jobId);
  const waiting = recipients.filter((person) => queued.has(messageKey(person.name, person.text, sentFiles)) || queued.has(messageKey(person.nameThen, person.text, sentFiles))).length;
  if (waiting > 0) return { ok: false, error: `${waiting}명은 같은 카톡이 이미 대기 중입니다. 대기 중인 발송을 먼저 보내거나 취소해 주세요.` };

  let files: StoredFile[];
  try {
    files = await copyStoredFiles(`again-${Date.now()}`, db.prepare("SELECT file_name, mime, size, path FROM send_job_files WHERE job_id = ? ORDER BY id").all(jobId) as StoredFile[]);
  } catch {
    return { ok: false, error: "그때 보낸 사진·파일을 찾을 수 없습니다. ‘문구 새로 쓰기’를 눌러 새로 붙여 주세요." };
  }
  const normal = SPEED_PRESETS.normal;
  const id = transaction(() => {
    const created = insertJob({
      userId: user.id,
      title: job.title,
      honorific: job.honorific_text,
      talkdown: job.talkdown_text,
      speed: { intervalMs: job.interval_ms ?? normal.intervalMs, splitCount: job.split_send_count ?? normal.splitCount, mode: job.send_mode ?? normal.mode },
      imageFirst: job.image_first === 1,
      recipients: recipients.map(({ name, text, friendId, studentId, byName }) => ({ name, text, friendId: friendId ?? undefined, studentId: studentId ?? undefined, byName })),
    });
    addJobFiles(created.id, files);
    const day = (db.prepare("SELECT strftime('%m/%d', ?, 'localtime') AS day").get(job.created_at) as { day: string }).day;
    db.prepare("UPDATE send_jobs SET memo = ? WHERE id = ?").run(`${day} 발송을 다시 보냄${who === "missed" ? " (못 받은 사람)" : ""}`, created.id);
    return created.id;
  });
  refresh();
  return { ok: true, id };
}

export type Sent = { id: number; at: string; text: string; status: "pending" | "sent" | "failed"; error: string | null; files: number };

/** What was sent to one KakaoTalk friend, or to a student under any name, newest first. */
export async function historyOf(name: string, studentId = 0): Promise<Sent[]> {
  const user = await requireUser();
  const rows = db
    .prepare(
      `SELECT r.id, j.created_at AS at, r.text, r.status, r.error, (SELECT count(*) FROM send_job_files f WHERE f.job_id = j.id) AS files
       FROM send_job_recipients r JOIN send_jobs j ON j.id = r.job_id
       WHERE j.user_id = ? AND (r.name = ? OR r.student_id = ?) AND NOT (r.status = 'pending' AND j.status IN ('canceled', 'done')) ORDER BY r.id DESC LIMIT 30`,
    )
    .all(user.id, String(name), Number(studentId) || 0) as Sent[];
  return rows.map(({ id, at, text, status, error, files }) => ({ id, at, text, status, error, files }));
}

// ---------- send jobs ----------

export async function createSendJob(formData: FormData): Promise<ActionResult> {
  const user = await requireUser();

  const honorific = String(formData.get("honorific") ?? "").trim();
  const talkdown = String(formData.get("talkdown") ?? "").trim();
  // Speed: a preset is taken from the server's own table; only "custom" uses the submitted numbers.
  const preset = formData.get("speedPreset") ?? "normal";
  if (!isSpeedPreset(preset)) return { ok: false, error: "발송 속도 설정이 올바르지 않습니다." };
  const speed: SpeedSetting =
    preset === "custom"
      ? {
          intervalMs: Number(formData.get("intervalMs")),
          splitCount: Number(formData.get("splitSendCount")),
          mode: formData.get("sendMode") === "normal" ? "normal" : "restart",
        }
      : SPEED_PRESETS[preset];
  if (preset === "custom") {
    const error = customSettingError(speed);
    if (error) return { ok: false, error };
  }
  const imageFirst = formData.get("imageFirst") === "on";
  const groupIds = ownedIds("groups", user.id, formData.getAll("groupIds").map(Number));
  const friendIds = ownedIds("friends", user.id, formData.getAll("friendIds").map(Number));
  const { files, problem } = filesOf(formData);

  if (!honorific && files.length === 0) return { ok: false, error: "메시지 내용이나 첨부 파일을 넣어 주세요." };
  if (honorific.length > 2000 || talkdown.length > 2000) return { ok: false, error: "메시지는 2000자까지 입력할 수 있습니다." };
  if (problem) return { ok: false, error: problem };

  // Recipients: members of the chosen groups and their subgroups plus individually chosen friends, each friend once.
  const ids = new Set(friendIds);
  if (groupIds.length > 0) {
    const placeholders = groupIds.map(() => "?").join(",");
    const members = db
      .prepare(`SELECT DISTINCT m.friend_id FROM group_members m JOIN groups g ON g.id = m.group_id WHERE g.id IN (${placeholders}) OR g.parent_id IN (${placeholders})`)
      .all(...groupIds, ...groupIds) as { friend_id: number }[];
    members.forEach((row) => ids.add(row.friend_id));
  }
  if (ids.size === 0) return { ok: false, error: "받는 사람을 한 명 이상 고르세요." };

  const recipientIds = [...ids];
  const placeholders = recipientIds.map(() => "?").join(",");
  const rows = db
    .prepare(`SELECT id, name, sender_type FROM friends WHERE user_id = ? AND id IN (${placeholders}) ORDER BY name, id`)
    .all(user.id, ...recipientIds) as { id: number; name: string; sender_type: SenderType }[];
  // Registered twice under one name it is still one chat: it must not get the message twice.
  const recipients = rows.filter((row, index) => row.name !== rows[index - 1]?.name);

  const via = vias();
  const firstLine = fillVia(honorific.split(/\r?\n/)[0] || (files.some((file) => !isImageType(file.type)) ? "파일 메시지" : "사진 메시지"), null).replaceAll(NAME_TOKEN, "○○").slice(0, 40);

  // Files first: a job must never exist without the files it was made with.
  const stored = await storeFiles(`hand-${Date.now()}`, files);
  const jobId = transaction(() => {
    const { id } = insertJob({
      userId: user.id,
      title: firstLine,
      honorific,
      talkdown,
      speed,
      imageFirst,
      recipients: recipients.map((recipient) => ({
        friendId: recipient.id,
        name: recipient.name,
        senderType: recipient.sender_type,
        text: fillVia(renderMessage(callName(recipient.name), recipient.sender_type, honorific, talkdown), via.get(recipient.name) ?? null),
      })),
    });
    addJobFiles(id, stored);
    return id;
  });

  refresh();
  return { ok: true, id: jobId, message: `${recipients.length}명에게 보낼 발송 요청을 만들었습니다.` };
}

// ---------- handing jobs to the PC program (contract: DAEMON_API.md "발송") ----------

/** Loads the not-yet-sent part of a job for the PC program and marks the job as sending. */
export async function getSendPayload(jobId: number): Promise<{ ok: true; payload: SendPayload } | { ok: false; error: string }> {
  const user = await requireUser();
  if (!(await keepLastResults(user.id))) return { ok: false, error: "PC 프로그램이 응답하지 않습니다. 잠시 뒤 다시 눌러 주세요." };
  const loaded = await loadSendPayload(user.id, jobId);
  refresh(); // also when nothing is left: people may have been closed just now
  return loaded;
}

/**
 * Stores per-recipient results reported by the PC program. When the run is over, the job is
 * done if nobody is left, otherwise it goes back to the queue so the rest can be sent later.
 */
export async function recordSendResults(
  jobId: number,
  results: { id: number; status: "sent" | "failed"; error?: string }[],
  finished: boolean,
): Promise<ActionResult> {
  const user = await requireUser();
  if (!saveSendResults(user.id, jobId, results, finished)) return { ok: false, error: "발송 요청을 찾을 수 없습니다." };
  refresh();
  return { ok: true };
}

/** Ends a job left "sending" that nobody follows any more; people without a result are never sent again by it. */
export async function closeJob(id: number): Promise<ActionResult> {
  const user = await requireUser();
  if (!db.prepare("SELECT 1 FROM send_jobs WHERE id = ? AND user_id = ? AND status = 'sending'").get(id, user.id)) return { ok: false, error: "보내는 중인 요청이 아닙니다." };
  const how = await closeLostJob(user.id, id);
  refresh();
  if (how === "offline") return { ok: false, error: "PC 프로그램이 응답하지 않아 결과를 알 수 없습니다. PC 프로그램이 켜진 뒤 다시 눌러 주세요." };
  if (how === "running") return { ok: false, error: "PC 프로그램이 아직 보내고 있습니다." };
  return { ok: true, message: how === "recorded" ? "PC 프로그램에 남아 있던 결과를 기록했습니다." : "결과를 알 수 없는 사람은 ‘보냈는지 알 수 없음’으로 정리했습니다. 채팅방에서 확인해 주세요." };
}

export async function cancelJob(id: number): Promise<ActionResult> {
  const user = await requireUser();
  const result = db
    .prepare("UPDATE send_jobs SET status = 'canceled' WHERE id = ? AND user_id = ? AND status = 'queued'")
    .run(id, user.id);
  refresh();
  return result.changes ? { ok: true, message: "발송 요청을 취소했습니다." } : { ok: false, error: "대기 중인 요청만 취소할 수 있습니다." };
}

/** 「바뀐 점」 was read: it is not shown again for this version. */
export async function markVersionSeen(): Promise<void> {
  await requireUser();
  const current = process.env.NINETALK_APP_VERSION;
  if (localMode() && current) setSetting("seen_version", current);
}
