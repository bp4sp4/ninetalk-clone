import "server-only";
import type { SenderType } from "./data";
import { db } from "./db";
import { callName } from "./payers";

// Friends and who is in which group, for the actions and the automatic adding of new friends (auto/friends.ts).
//
// A group can have subgroups (one level). Whoever is in a subgroup belongs to the group around it too, without a row
// there: somebody has a row in the outer group only while they are in none of its subgroups.

/** Puts people in a group. Returns how many were not in it before. Call it inside a transaction. */
export function joinGroup(groupId: number, friendIds: readonly number[]): number {
  const { parent_id: parent } = db.prepare("SELECT parent_id FROM groups WHERE id = ?").get(groupId) as { parent_id: number | null };
  const add = db.prepare(
    `INSERT OR IGNORE INTO group_members (group_id, friend_id) SELECT ?1, ?2
     WHERE NOT EXISTS (SELECT 1 FROM group_members m JOIN groups g ON g.id = m.group_id WHERE g.parent_id = ?1 AND m.friend_id = ?2)`,
  );
  const leaveOuter = db.prepare("DELETE FROM group_members WHERE group_id = ? AND friend_id = ?");
  let joined = 0;
  for (const id of friendIds) {
    joined += Number(add.run(groupId, id).changes);
    if (parent !== null) leaveOuter.run(parent, id);
  }
  return joined;
}

/** Takes people out of a group and all its subgroups. Call it inside a transaction. */
export function leaveGroup(groupId: number, friendIds: readonly number[]) {
  const leave = db.prepare("DELETE FROM group_members WHERE friend_id = ?2 AND group_id IN (SELECT id FROM groups WHERE id = ?1 OR parent_id = ?1)");
  for (const id of friendIds) leave.run(groupId, id);
}

/** Registers the names that are not registered yet and puts all of them in the group. Call it inside a transaction. */
export function registerFriends(userId: number, names: readonly string[], senderType: SenderType, groupId?: number): { added: string[]; joined: number } {
  // The first of several with one name: a message goes to the name, so one is enough in a group.
  const existing = new Map(
    (db.prepare("SELECT id, name FROM friends WHERE user_id = ? ORDER BY id DESC").all(userId) as { id: number; name: string }[]).map((row) => [row.name, row.id]),
  );
  const added = names.filter((name) => !existing.has(name));
  const insert = db.prepare("INSERT INTO friends (user_id, name, sender_type) VALUES (?, ?, ?) RETURNING id");
  const ids = added.map((name) => (insert.get(userId, name, senderType) as { id: number }).id);
  if (groupId === undefined) return { added, joined: 0 };
  joinGroup(groupId, ids);
  // Those already registered belong in it too, unless somebody of that name is in it.
  const members = new Set(
    (
      db
        .prepare("SELECT f.name FROM group_members m JOIN friends f ON f.id = m.friend_id JOIN groups g ON g.id = m.group_id WHERE ? IN (g.id, g.parent_id)")
        .all(groupId) as { name: string }[]
    ).map((row) => row.name),
  );
  return { added, joined: joinGroup(groupId, names.filter((name) => existing.has(name) && !members.has(name)).map((name) => existing.get(name)!)) };
}

/**
 * A friend is called something else in KakaoTalk now. Who they are tied to (a student, somebody of the office's list)
 * comes along, unless the new name is tied to another person, or a friend of the old name is still there. With another
 * name in it ("홍길동 1234" to "김철수 1234") it may be somebody else now: then only when the user said it is the same person.
 * Call it inside a transaction.
 */
export function renameFriend(id: number, to: string, same = false) {
  const { name: from } = db.prepare("SELECT name FROM friends WHERE id = ?").get(id) as { name: string };
  if (from === to) return;
  const alone = db.prepare("SELECT 1 FROM friends WHERE name = ? AND id != ?").get(from, id) === undefined;
  if (alone && (same || callName(from) === callName(to))) {
    db.prepare("UPDATE student_links SET kakao_name = ?2 WHERE kakao_name = ?1 AND NOT EXISTS (SELECT 1 FROM student_links WHERE kakao_name = ?2)").run(from, to);
    if (!db.prepare("SELECT 1 FROM office_links WHERE kakao_name = ? AND gone = 0").get(to)) {
      const moved = db.prepare("SELECT 1 FROM office_links WHERE kakao_name = ? AND gone = 0").get(from);
      if (moved) db.prepare("DELETE FROM office_links WHERE kakao_name = ?").run(to); // ties to an earlier friend of that name
      db.prepare("UPDATE office_links SET kakao_name = ?2 WHERE kakao_name = ?1 AND gone = 0").run(from, to);
    }
    db.prepare("INSERT OR IGNORE INTO office_refused (row_id, kakao_name) SELECT row_id, ?2 FROM office_refused WHERE kakao_name = ?1").run(from, to);
  }
  db.prepare("UPDATE friends SET name = ? WHERE id = ?").run(to, id);
}

/** Two entries that turned out to be one friend: groups and memo go to the first one, the other is removed. Call it inside a transaction. */
export function mergeFriend(id: number, other: number) {
  for (const { group_id } of db.prepare("SELECT group_id FROM group_members WHERE friend_id = ?").all(other) as { group_id: number }[]) joinGroup(group_id, [id]);
  const memoOf = (one: number) => (db.prepare("SELECT memo FROM friends WHERE id = ?").get(one) as { memo: string }).memo;
  const memo = [...new Set([memoOf(id), memoOf(other)])].filter(Boolean).join(" / ").slice(0, 200);
  db.prepare("UPDATE friends SET memo = ? WHERE id = ?").run(memo, id);
  db.prepare("DELETE FROM friends WHERE id = ?").run(other);
}
