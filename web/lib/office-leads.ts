import "server-only";
// The office's "내 담당" on this PC (table office_leads), and which KakaoTalk friend each one is (table office_links).
import { db, getSetting, setSetting, transaction } from "./db";
import { linkOf, matchLeads, parseLeads, viaOf, type LeadList, type LeadMatch, type OfficeText } from "./leads";
import { fetchLeads, OFFICE_ORIGIN, OfficeError, TOKEN_MARK } from "./office";

export type StoredLeads = LeadList & { fetchedAt: number };

const FRESH_MS = 5 * 60_000;
/** After a try, the page does not ask (and wait) again for this long: it is drawn again after every link. */
const RETRY_MS = 60_000;
/** How long the page waits for the office when it has an older list to show. */
const WAIT_MS = 8_000;

const store = globalThis as unknown as { ninetalkLeadsLoading?: Promise<void> | null; ninetalkLeadsProblem?: string; ninetalkLeadsTried?: number };

export function storedLeads(): StoredLeads | null {
  const row = db.prepare("SELECT fetched_at, mark, body FROM office_leads WHERE id = 1").get() as { fetched_at: number; mark: string; body: string } | undefined;
  const list = row?.mark === TOKEN_MARK ? parseLeads(JSON.parse(row.body)) : null; // another token is another person's list
  return list && { ...list, fetchedAt: row!.fetched_at };
}
/** Why the list may be an old one, or "". */
export const leadsProblem = () => (store.ninetalkLeadsLoading ? "오피스가 아직 답하지 않았습니다. 잠시 뒤 ‘새로 불러오기’를 눌러 주세요." : (store.ninetalkLeadsProblem ?? ""));

/** When the office was asked last, whether it answered or not. */
export const leadsTriedAt = () => store.ninetalkLeadsTried ?? 0;

/** Asks the office again; callers at the same time share one request. */
export function refreshLeads(): Promise<void> {
  return (store.ninetalkLeadsLoading ??= (async () => {
    store.ninetalkLeadsTried = Date.now();
    try {
      const { list, body } = await fetchLeads();
      transaction(() => {
        // Another staff member's links say who is who in that person's KakaoTalk.
        const owner = `${OFFICE_ORIGIN} ${list.userId}`;
        if (getSetting("office_leads_owner") !== owner) {
          db.exec("DELETE FROM office_links; DELETE FROM office_refused");
          setSetting("office_leads_owner", owner);
        }
        db.prepare(
          "INSERT INTO office_leads (id, fetched_at, mark, body) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET fetched_at = excluded.fetched_at, mark = excluded.mark, body = excluded.body",
        ).run(Date.now(), TOKEN_MARK, body);
      });
      store.ninetalkLeadsProblem = "";
    } catch (error) {
      store.ninetalkLeadsProblem = error instanceof OfficeError ? error.message : "오피스 목록을 불러오지 못했습니다.";
      if (error instanceof OfficeError && error.kind === "none") db.exec("DELETE FROM office_leads");
      throw error;
    }
  })().finally(() => {
    store.ninetalkLeadsLoading = null;
  }));
}

/** The list for the page: asked again when it is old, the older one when the office is slow or does not answer. */
export async function freshLeads(): Promise<StoredLeads | null> {
  const stored = storedLeads();
  if (stored && (Math.abs(Date.now() - stored.fetchedAt) < FRESH_MS || Math.abs(Date.now() - (store.ninetalkLeadsTried ?? 0)) < RETRY_MS)) return stored;
  const loading = refreshLeads().catch(() => {});
  await (stored ? Promise.race([loading, new Promise((resolve) => setTimeout(resolve, WAIT_MS))]) : loading);
  return storedLeads();
}

const TEXTS_FRESH_MS = 60 * 60_000;
/** The first time the writing page waits this long for them; later ones come with the next look at the page. */
const TEXTS_WAIT_MS = 1_500;

/** The texts the office keeps for all staff. They come with the list of people, which the writing pages do not need. */
export async function officeTexts(): Promise<OfficeText[]> {
  const stored = storedLeads();
  if ((!stored || Math.abs(Date.now() - stored.fetchedAt) > TEXTS_FRESH_MS) && Math.abs(Date.now() - (store.ninetalkLeadsTried ?? 0)) > RETRY_MS) {
    const loading = refreshLeads().catch(() => {});
    if (!stored) await Promise.race([loading, new Promise((resolve) => setTimeout(resolve, TEXTS_WAIT_MS))]);
  }
  return (stored ?? storedLeads())?.texts ?? [];
}

/** office row id -> KakaoTalk friend name */
export const leadLinks = () => new Map((db.prepare("SELECT row_id, kakao_name FROM office_links").all() as { row_id: string; kakao_name: string }[]).map((row) => [row.row_id, row.kakao_name]));

/** Linked names whose friend was removed or renamed here since. */
export const goneNames = () => new Set((db.prepare("SELECT DISTINCT kakao_name FROM office_links WHERE gone = 1").all() as { kakao_name: string }[]).map((row) => row.kakao_name));

/** KakaoTalk name -> where that person came from, for the ones tied to one person of the list. */
export function vias(): Map<string, string> {
  const links = leadLinks();
  const gone = goneNames();
  const found = new Map<string, string | null>();
  for (const lead of storedLeads()?.people ?? []) {
    const name = linkOf(lead, links);
    if (name && !gone.has(name)) found.set(name, found.has(name) ? null : viaOf(lead)); // two people: nobody knows which one
  }
  return new Map([...found].flatMap(([name, via]) => (via ? [[name, via] as const] : [])));
}

/** Who each person of the list is, after tying everybody whose name and number are a friend's. */
export function linkSure(list: LeadList, friendNames: readonly string[]): (LeadMatch & { auto?: boolean })[] {
  const refused = new Set((db.prepare("SELECT row_id, kakao_name FROM office_refused").all() as { row_id: string; kakao_name: string }[]).map((row) => `${row.row_id} ${row.kakao_name}`));
  const there = new Set(friendNames);
  const match = () => matchLeads(list.people, friendNames, leadLinks(), goneNames(), refused);
  let matches = match();
  // Again after tying some: their friends are no longer offered to others.
  for (let round = 0; round < 3; round++) {
    // Ties made by hand are left for a person to change.
    const byHand = db.prepare("SELECT row_id, kakao_name FROM office_links WHERE auto = 0 AND gone = 0").all() as { row_id: string; kakao_name: string }[];
    const heldByHand = new Set(byHand.map((row) => row.kakao_name));
    const rowsByHand = new Set(byHand.filter((row) => there.has(row.kakao_name)).map((row) => row.row_id));
    const free = (index: number, kakaoName: string) => !heldByHand.has(kakaoName) && !list.people[index].rows.some((row) => rowsByHand.has(row.id));
    const sure = matches.flatMap((found, index) => (found.state === "sure" && free(index, found.kakaoName) ? [{ index, kakaoName: found.kakaoName }] : []));
    if (sure.length === 0) break;
    transaction(() => {
      const drop = db.prepare("DELETE FROM office_links WHERE kakao_name = ?");
      const put = db.prepare("INSERT INTO office_links (row_id, kakao_name, auto) VALUES (?, ?, 1) ON CONFLICT(row_id) DO UPDATE SET kakao_name = excluded.kakao_name, gone = 0, auto = 1");
      for (const { index, kakaoName } of sure) {
        drop.run(kakaoName); // two people had it, or somebody who is not on the list any more
        for (const { id } of list.people[index].rows) put.run(id, kakaoName);
      }
    });
    matches = match();
  }
  const auto = new Set((db.prepare("SELECT kakao_name FROM office_links WHERE auto = 1").all() as { kakao_name: string }[]).map((row) => row.kakao_name));
  return matches.map((found): LeadMatch & { auto?: boolean } => {
    if (found.state === "linked") return { ...found, auto: auto.has(found.kakaoName) };
    return found.state === "sure" ? { state: "maybe", candidates: [{ kakaoName: found.kakaoName, alike: "same" }], lost: null } : found;
  });
}

/** Ties people (by one of their row ids) to KakaoTalk friends; an empty name removes the tie. Returns the names somebody else has. */
export function linkLeads(list: LeadList, wanted: readonly { rowId: string; kakaoName: string }[]): { done: number; taken: { kakaoName: string; by: string }[] } | null {
  const leadOf = new Map(list.people.flatMap((lead) => lead.rows.map((row) => [row.id, lead] as const)));
  if (!wanted.every(({ rowId }) => leadOf.has(rowId))) return null;
  const taken: { kakaoName: string; by: string }[] = [];
  transaction(() => {
    const links = leadLinks();
    const gone = goneNames();
    const drop = db.prepare("DELETE FROM office_links WHERE row_id = ?");
    const put = db.prepare("INSERT INTO office_links (row_id, kakao_name) VALUES (?, ?)");
    const refuse = db.prepare("INSERT OR IGNORE INTO office_refused (row_id, kakao_name) VALUES (?, ?)");
    const allow = db.prepare("DELETE FROM office_refused WHERE row_id = ? AND kakao_name = ?");
    for (const { rowId, kakaoName } of wanted) {
      const lead = leadOf.get(rowId)!;
      // One friend for two people: that friend would get the other one's messages. Two who have it already count as not
      // linked (matchLeads): then it is for the one chosen now.
      const holders = kakaoName && !gone.has(kakaoName) ? list.people.filter((other) => linkOf(other, links) === kakaoName) : [];
      if (holders.length === 1 && holders[0] !== lead) {
        taken.push({ kakaoName, by: holders[0].name });
        continue;
      }
      // Nobody else keeps it, not even somebody who is not on the list now and may come back.
      for (const [id, name] of kakaoName ? [...links] : []) {
        if (name !== kakaoName) continue;
        for (const other of leadOf.get(id)?.rows.map((row) => row.id) ?? [id]) {
          drop.run(other);
          links.delete(other);
        }
      }
      gone.delete(kakaoName);
      const before = linkOf(lead, links);
      for (const { id } of lead.rows) {
        if (before !== null && before !== kakaoName) refuse.run(id, before);
        allow.run(id, kakaoName);
        drop.run(id);
        links.delete(id);
        if (!kakaoName) continue;
        put.run(id, kakaoName);
        links.set(id, kakaoName);
      }
    }
  });
  return { done: wanted.length - taken.length, taken };
}
