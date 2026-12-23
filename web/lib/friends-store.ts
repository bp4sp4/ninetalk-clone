import "server-only";
import type { SenderType } from "./data";
import { db } from "./db";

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
