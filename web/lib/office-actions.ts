"use server";

import { refresh } from "next/cache";
import type { ActionResult } from "./actions";
import { requireUser } from "./auth";
import { clearFind, startFind, stopFind, toFind } from "./auto/find";
import { db } from "./db";
import { isAbsentText, MEMO_LENGTH, MEMO_MOST } from "./leads";
import { OfficeError, sendMemo } from "./office";
import { leadsTriedAt, linkLeads, linkSure, refreshLeads, storedLeads } from "./office-leads";
import { currentSnapshot } from "./students";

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

const SYNC_AFTER_MS = 60_000;
/** Somebody came back to the page, maybe from the office: shows what was changed there. Quiet when the office does not answer. */
export async function syncLeads(): Promise<void> {
  await requireUser();
  if (Math.abs(Date.now() - Math.max(storedLeads()?.fetchedAt ?? 0, leadsTriedAt())) < SYNC_AFTER_MS) return;
  await refreshLeads().catch(() => {});
  refresh();
}

/** Leaves the same memo on these people in the office and moves the day to get in touch; "" leaves either as it is. */
export async function saveMemo(rowIds: string[], content: string, contactDate: string): Promise<ActionResult> {
  await requireUser();
  const text = String(content).trim();
  const date = String(contactDate).trim();
  if (!text && !date) return { ok: false, error: "메모나 다음 연락 예정일을 적어 주세요." };
  if (text.length > MEMO_LENGTH) return { ok: false, error: "메모는 2,000자까지입니다." };
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: "날짜를 다시 골라 주세요." };
  const known = new Set(storedLeads()?.people.flatMap((lead) => lead.rows.map((row) => row.id)));
  if (!Array.isArray(rowIds) || rowIds.length === 0 || !rowIds.every((id) => known.has(id))) return { ok: false, error: "오피스 목록이 바뀌었습니다. 새로 불러온 뒤 다시 해 주세요." };
  if (rowIds.length > MEMO_MOST) return { ok: false, error: `한 번에 ${MEMO_MOST}명까지 저장할 수 있습니다.` };
  try {
    const { count } = await sendMemo(rowIds, text, date);
    return { ok: true, message: `오피스에 저장했습니다: ${[text && `메모 ${count}명`, date && `연락 예정일 ${rowIds.length}명`].filter(Boolean).join(", ")}` };
  } catch (error) {
    if (error instanceof OfficeError) return { ok: false, error: error.message };
    throw error;
  } finally {
    // Also after a failure: part of it may be saved, or somebody is another person's now.
    await refreshLeads().catch(() => {});
    refresh();
  }
}

export type FromOffice = {
  friends: { id: number; name: string }[];
  /** Of the list, but not tied to a KakaoTalk friend. */
  unlinked: string[];
  /** Not on this PC's list: another staff member's, or taken off it. */
  unknown: number;
  text: string | null;
  writePage: "/students" | "/compose";
};
/** Who was picked in the office (한평생톡으로 보내기), by row ids, and the text chosen there. */
export async function openFromOffice(rows: string[], textId: string | null): Promise<{ ok: true; opened: FromOffice } | { ok: false; error: string }> {
  const user = await requireUser();
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > MEMO_MOST || !rows.every((row) => typeof row === "string")) return { ok: false, error: "오피스에서 고른 사람을 알아보지 못했습니다. 오피스에서 다시 눌러 주세요." };
  const has = (list: ReturnType<typeof storedLeads>) => {
    const ids = new Set(list?.people.flatMap((lead) => lead.rows.map((row) => row.id)));
    return rows.every((row) => ids.has(row)) && (textId === null || list!.texts.some((item) => item.id === textId));
  };
  let list = storedLeads();
  // 부재중 N차 was written there just now: the list here still has the round before.
  if (!has(list) || (textId !== null && isAbsentText(textId))) {
    try {
      await refreshLeads(); // somebody new, or a new text
    } catch (error) {
      if (!(error instanceof OfficeError)) throw error;
      if (!list) return { ok: false, error: error.message };
    }
    list = storedLeads();
  }
  if (!list) return { ok: false, error: "오피스 목록을 불러오지 못했습니다. 오피스에서 다시 눌러 주세요." };
  const wanted = new Set(rows);
  const friends = new Map((db.prepare("SELECT id, name FROM friends WHERE user_id = ?").all(user.id) as { id: number; name: string }[]).map((friend) => [friend.name, friend.id]));
  const matches = linkSure(list, friendNames(user.id));
  const people = list.people.flatMap((lead, index) => (lead.rows.some((row) => wanted.has(row.id)) ? [{ lead, match: matches[index] }] : []));
  const seen = new Set(people.flatMap(({ lead }) => lead.rows.map((row) => row.id)));
  const text = textId === null ? null : (list.texts.find((item) => item.id === textId)?.text ?? null);
  if (textId !== null && text === null) return { ok: false, error: "오피스 문구를 받지 못했습니다. 잠시 뒤 오피스에서 다시 눌러 주세요." };
  return {
    ok: true,
    opened: {
      friends: people.flatMap(({ match }) => (match.state === "linked" ? [{ id: friends.get(match.kakaoName)!, name: match.kakaoName }] : [])),
      unlinked: people.flatMap(({ lead, match }) => (match.state === "linked" ? [] : [lead.name])),
      unknown: rows.filter((row) => !seen.has(row)).length,
      text,
      writePage: currentSnapshot() ? "/students" : "/compose",
    },
  };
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
