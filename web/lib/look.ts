import type { KakaoFriendList } from "./daemon";
import { isSame, type Lead } from "./leads.ts";
import { searchKey } from "./message.ts";

/** Somebody KakaoTalk has by that name. count: friends of exactly this name; uncertain: read off the screen with a doubt. */
export type Hit = { name: string; count: number; uncertain: boolean };
export type Looked = { hits: Hit[]; unreadable: number; /** Why it did not (fully) work, for the user. */ problem: string };

/** Who fits what was typed. whole: all friends were read, not only looked up. */
export function foundNames(list: KakaoFriendList, query: string, whole: boolean): Pick<Looked, "hits" | "unreadable"> {
  const key = searchKey(query);
  const hits = new Map<string, Hit>();
  for (const { name, ocr_uncertain } of list.friend_list) {
    // A name that came up in the search but was read wrong may not contain what was typed.
    if (!searchKey(name).includes(key) && (whole || !ocr_uncertain)) continue;
    const hit = hits.get(name) ?? { name, count: 0, uncertain: list.ocr_precise === false };
    hits.set(name, { name, count: hit.count + 1, uncertain: hit.uncertain || ocr_uncertain === true });
  }
  return { hits: [...hits.values()], unreadable: whole ? 0 : (list.unreadable_count ?? 0) };
}

/**
 * What a search for people of the office's list found. fresh: name and number are one of these people's, read without a
 * doubt. others: came up as well, but not surely one of them; nobody would know of them if they were left out.
 * probes: registered friends that were looked up first, whose results are among them; null when the whole list was read.
 */
export function pickFound(result: KakaoFriendList, leads: readonly Lead[], known: readonly string[], probes: readonly string[] | null): { fresh: string[]; doubtful: string[]; others: string[]; unreadable: number } {
  const here = new Set(known);
  const times = new Map<string, number>();
  for (const { name } of result.friend_list) times.set(name, (times.get(name) ?? 0) + 1);
  const unknown = result.friend_list.filter(({ name }) => !here.has(name) && name.length <= 50);
  const theirs = unknown.filter(({ name }) => leads.some((lead) => isSame(lead, name)));
  const poor = result.ocr_precise === false || (result.unchecked_count ?? 0) > 0;
  const fresh = theirs.filter(({ name, ocr_uncertain }) => !poor && !ocr_uncertain && times.get(name) === 1).map(({ name }) => name);
  const sure = new Set(fresh);
  const same = new Set(theirs.map(({ name }) => name));
  const keys = probes?.map(searchKey) ?? [];
  const others = probes === null ? [] : [...new Set(unknown.map(({ name }) => name))].filter((name) => !same.has(name) && !keys.some((key) => searchKey(name).includes(key)));
  return { fresh, doubtful: [...same].filter((name) => !sure.has(name)), others, unreadable: probes ? (result.unreadable_count ?? 0) : 0 };
}
