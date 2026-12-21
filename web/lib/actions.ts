"use server";

import { refresh } from "next/cache";
import { isImageType } from "./attachments";
import { requireUser } from "./auth";
import { db, transaction } from "./db";
import { addJobFiles, closeLostJob, filesOf, insertJob, keepLastResults, loadSendPayload, saveSendResults, storeFiles, type SendPayload } from "./jobs";
import { NAME_TOKEN, renderMessage } from "./message";
import { SPEED_PRESETS, customSettingError, isSpeedPreset, type SpeedSetting } from "./send-speed";
import type { SenderType } from "./data";

/** `id`: the row an action created, when the caller needs it (e.g. the new send job). */
export type ActionResult = { ok: true; message?: string; id?: number } | { ok: false; error: string };

const MAX_NAME_LENGTH = 50;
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

  // The first of several with one name: a message goes to the name, so one is enough in a group.
  const existing = new Map(
    (db.prepare("SELECT id, name FROM friends WHERE user_id = ? ORDER BY id DESC").all(user.id) as { id: number; name: string }[]).map((row) => [row.name, row.id]),
  );
  const fresh = cleaned.filter((name) => !existing.has(name));
  let joined = 0;

  transaction(() => {
    const insert = db.prepare("INSERT INTO friends (user_id, name, sender_type) VALUES (?, ?, ?) RETURNING id");
    const join = db.prepare("INSERT OR IGNORE INTO group_members (group_id, friend_id) VALUES (?, ?)");
    for (const name of fresh) {
      const { id } = insert.get(user.id, name, senderType) as { id: number };
      if (targetGroup) join.run(targetGroup, id);
    }
    // Pasted into a group: those already registered belong in it too.
    if (targetGroup) {
      const members = new Set(
        (db.prepare("SELECT f.name FROM group_members m JOIN friends f ON f.id = m.friend_id WHERE m.group_id = ?").all(targetGroup) as { name: string }[]).map((row) => row.name),
      );
      for (const name of cleaned) if (existing.has(name) && !members.has(name)) joined += Number(join.run(targetGroup, existing.get(name)!).changes);
    }
  });

  refresh();
  const skipped = cleaned.length - fresh.length;
  if (targetGroup) {
    const parts = [fresh.length > 0 && `새로 등록 ${fresh.length}명`, joined > 0 && `이미 등록된 친구 ${joined}명`].filter(Boolean);
    return { ok: true, message: parts.length > 0 ? `그룹에 넣었습니다: ${parts.join(", ")}` : "모두 이미 이 그룹에 있습니다." };
  }
  return { ok: true, message: `${fresh.length}명 추가${skipped ? `, 이미 있는 이름 ${skipped}명은 건너뜀` : ""}` };
}

export async function updateFriend(id: number, fields: { name?: string; senderType?: SenderType; memo?: string }): Promise<ActionResult> {
  const user = await requireUser();
  if (ownedIds("friends", user.id, [id]).length === 0) return { ok: false, error: "친구를 찾을 수 없습니다." };

  if (fields.name !== undefined) {
    const name = fields.name.trim();
    if (!name || name.length > MAX_NAME_LENGTH) return { ok: false, error: "이름은 1~50자로 입력하세요." };
    db.prepare("UPDATE friends SET name = ? WHERE id = ?").run(name, id);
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

// ---------- groups ----------

/** Adds groups by name; `id` is the first new one. */
export async function createGroups(names: string[]): Promise<ActionResult> {
  const user = await requireUser();
  const wanted = Array.isArray(names) ? [...new Set(names.map((name) => String(name).trim()))] : [];
  if (wanted.length === 0 || wanted.length > 20 || wanted.some((name) => !name || name.length > 30)) return { ok: false, error: "그룹 이름은 1~30자로 입력하세요." };
  const taken = new Set((db.prepare("SELECT name FROM groups WHERE user_id = ?").all(user.id) as { name: string }[]).map((row) => row.name));
  const fresh = wanted.filter((name) => !taken.has(name));
  if (fresh.length === 0) return { ok: false, error: `‘${wanted[0]}’ 그룹이 이미 있습니다.` };

  let first: number | undefined;
  transaction(() => {
    let { n } = db.prepare("SELECT coalesce(max(sort_order), -1) + 1 AS n FROM groups WHERE user_id = ?").get(user.id) as { n: number };
    const insert = db.prepare("INSERT INTO groups (user_id, name, sort_order) VALUES (?, ?, ?) RETURNING id");
    for (const name of fresh) {
      const { id } = insert.get(user.id, name, n++) as { id: number };
      first ??= id;
    }
  });
  refresh();
  return { ok: true, id: first };
}

export async function renameGroup(id: number, name: string): Promise<ActionResult> {
  const user = await requireUser();
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 30) return { ok: false, error: "그룹 이름은 1~30자로 입력하세요." };
  if (ownedIds("groups", user.id, [id]).length === 0) return { ok: false, error: "그룹을 찾을 수 없습니다." };
  if (db.prepare("SELECT 1 FROM groups WHERE user_id = ? AND name = ? AND id != ?").get(user.id, trimmed, id)) return { ok: false, error: `‘${trimmed}’ 그룹이 이미 있습니다.` };
  db.prepare("UPDATE groups SET name = ? WHERE id = ?").run(trimmed, id);
  refresh();
  return { ok: true };
}

export async function deleteGroup(id: number): Promise<ActionResult> {
  const user = await requireUser();
  if (ownedIds("groups", user.id, [id]).length === 0) return { ok: false, error: "그룹을 찾을 수 없습니다." };
  transaction(() => {
    db.prepare("DELETE FROM groups WHERE id = ?").run(id);
  });
  refresh();
  return { ok: true, message: "그룹을 삭제했습니다. 친구는 남아 있습니다." };
}

export async function moveGroup(id: number, direction: "up" | "down"): Promise<ActionResult> {
  const user = await requireUser();
  const order = db.prepare("SELECT id FROM groups WHERE user_id = ? ORDER BY sort_order, id").all(user.id) as { id: number }[];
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
  transaction(() => {
    const join = db.prepare("INSERT OR IGNORE INTO group_members (group_id, friend_id) VALUES (?, ?)");
    for (const id of owned) join.run(groupId, id);
  });
  refresh();
  return { ok: true, message: `${owned.length}명을 그룹에 넣었습니다.` };
}

/** Out of one group and into another in one step: a lead that got further. */
export async function moveToGroup(fromId: number, toId: number, friendIds: number[]): Promise<ActionResult> {
  const user = await requireUser();
  if (fromId === toId || ownedIds("groups", user.id, [fromId, toId]).length !== 2) return { ok: false, error: "그룹을 찾을 수 없습니다." };
  const owned = ownedIds("friends", user.id, friendIds);
  transaction(() => {
    const leave = db.prepare("DELETE FROM group_members WHERE group_id = ? AND friend_id = ?");
    const join = db.prepare("INSERT OR IGNORE INTO group_members (group_id, friend_id) VALUES (?, ?)");
    for (const id of owned) {
      leave.run(fromId, id);
      join.run(toId, id);
    }
  });
  refresh();
  const { name } = db.prepare("SELECT name FROM groups WHERE id = ?").get(toId) as { name: string };
  return { ok: true, message: `${owned.length}명을 ‘${name}’ 그룹으로 옮겼습니다.` };
}

export async function removeFromGroup(groupId: number, friendIds: number[]): Promise<ActionResult> {
  const user = await requireUser();
  if (ownedIds("groups", user.id, [groupId]).length === 0) return { ok: false, error: "그룹을 찾을 수 없습니다." };
  const owned = ownedIds("friends", user.id, friendIds);
  transaction(() => {
    const leave = db.prepare("DELETE FROM group_members WHERE group_id = ? AND friend_id = ?");
    for (const id of owned) leave.run(groupId, id);
  });
  refresh();
  return { ok: true, message: `${owned.length}명을 그룹에서 뺐습니다.` };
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

  // Recipients: members of the chosen groups plus individually chosen friends, each friend once.
  const ids = new Set(friendIds);
  if (groupIds.length > 0) {
    const placeholders = groupIds.map(() => "?").join(",");
    const members = db
      .prepare(`SELECT DISTINCT friend_id FROM group_members WHERE group_id IN (${placeholders})`)
      .all(...groupIds) as { friend_id: number }[];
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

  const firstLine = (honorific.split(/\r?\n/)[0] || (files.some((file) => !isImageType(file.type)) ? "파일 메시지" : "이미지 메시지")).replaceAll(NAME_TOKEN, "○○").slice(0, 40);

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
        text: renderMessage(recipient.name, recipient.sender_type, honorific, talkdown),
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
  if (loaded.ok) refresh();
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
