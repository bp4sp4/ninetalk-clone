import type { KakaoFriendList } from "./daemon";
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
