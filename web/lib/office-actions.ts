"use server";

import { refresh } from "next/cache";
import type { ActionResult } from "./actions";
import { requireUser } from "./auth";
import { clearFind, startFind, stopFind, toFind } from "./auto/find";
import { db } from "./db";
import { OfficeError } from "./office";
import { linkLeads, linkSure, refreshLeads, storedLeads } from "./office-leads";

export async function reloadLeads(): Promise<ActionResult> {
  await requireUser();
  try {
    await refreshLeads();
    return { ok: true, message: "오피스에서 내 담당을 새로 불러왔습니다." };
  } catch (error) {
    if (error instanceof OfficeError) return { ok: false, error: error.message };
    throw error;
  } finally {
    refresh();
  }
}

/** Says which KakaoTalk friend each person of the office is; an empty name takes it back. */
export async function saveLeadLinks(links: { rowId: string; kakaoName: string }[]): Promise<ActionResult> {
  const user = await requireUser();
  const list = storedLeads();
  if (!list || !Array.isArray(links) || links.length === 0 || links.length > 5000 || !links.every((link) => typeof link?.rowId === "string" && typeof link.kakaoName === "string")) {
    return { ok: false, error: "오피스 목록이 바뀌었습니다. 새로 불러온 뒤 다시 해 주세요." };
  }
  const friends = new Map((db.prepare("SELECT name, count(*) AS n FROM friends WHERE user_id = ? GROUP BY name").all(user.id) as { name: string; n: number }[]).map((friend) => [friend.name, friend.n]));
  // Messages go by the name: with two friends of one name nobody can say who gets them.
  const wrong = links.find((link) => link.kakaoName && friends.get(link.kakaoName) !== 1);
  if (wrong) {
    refresh();
    return { ok: false, error: friends.has(wrong.kakaoName) ? `카톡 친구 중에 ‘${wrong.kakaoName}’이(가) 둘 이상이라 연결할 수 없습니다. 카카오톡에서 이름을 서로 다르게 바꾼 뒤 다시 해 주세요.` : `카톡 친구 목록이 바뀌었습니다. ‘${wrong.kakaoName}’은(는) 이제 목록에 없습니다.` };
  }
  const result = linkLeads(list, links);
  refresh();
  if (!result) return { ok: false, error: "오피스 목록이 바뀌었습니다. 새로 불러온 뒤 다시 해 주세요." };
  const { done, taken } = result;
  if (taken.length > 0) {
    const more = taken.length > 1 ? ` 이런 사람이 ${taken.length - 1}명 더 있습니다.` : "";
    return { ok: false, error: `${done > 0 ? `${done}명은 연결했습니다. ` : ""}‘${taken[0].kakaoName}’은(는) 이미 ${taken[0].by}님과 연결되어 있습니다.${more}` };
  }
  return { ok: true, message: !links[0].kakaoName ? "연결을 풀었습니다." : `${done}명을 카톡 친구와 연결했습니다.` };
}

const friendNames = (userId: number) => (db.prepare("SELECT name FROM friends WHERE user_id = ?").all(userId) as { name: string }[]).map((row) => row.name);

/** Looks for new KakaoTalk friends by the name and number of one person (by a row id), or of the latest ones not tied yet. */
export async function findNewFriends(rowId?: string): Promise<ActionResult> {
  const user = await requireUser();
  const list = storedLeads();
  if (!list) return { ok: false, error: "오피스 목록이 없습니다. 새로 불러온 뒤 다시 해 주세요." };
  const leads = rowId === undefined ? toFind(list.people, linkSure(list, friendNames(user.id))) : list.people.filter((lead) => lead.last4 && lead.rows.some((row) => row.id === rowId));
  const problem = await startFind(user.id, leads, list.people);
  return problem === null ? { ok: true } : { ok: false, error: problem };
}

export async function stopFinding(): Promise<ActionResult> {
  await requireUser();
  stopFind();
  return { ok: true };
}

/** What the last search had to say was read. */
export async function closeFindNote(): Promise<ActionResult> {
  await requireUser();
  clearFind();
  refresh();
  return { ok: true };
}
