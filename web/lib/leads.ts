// The people a staff member looks after in the office's 영업팀 workspace ("내 담당"), and which KakaoTalk friend each one is.
import { isCalled, matchesOf, type PayerMatch } from "./payers.ts";

export const LEAD_KINDS = { hakjeom: "학점은행제", cert: "민간자격증", nationwide: "전국실습반" } as const;
export type LeadKind = keyof typeof LEAD_KINDS;

/** Could not be reached on the phone: how many times by now, and since when. */
export type Absent = { round: 1 | 2 | 3; on: string };

export type Lead = {
  name: string;
  /** Last four digits of the phone, "" when the office has none. */
  last4: string;
  /** The middle four, "" when it is not a 010 number or the office does not tell. */
  mid4: string;
  /** The office has a record that they agreed to advertising messages. */
  agreed: boolean;
  /** Latest first; at least one. next: the day staff planned to get in touch. */
  rows: { id: string; kind: LeadKind; status: string; next: string | null; absent?: Absent; /** Where they saw the course, in words they may read: "당근". Not there when nobody knows. */ via?: string }[];
};
/** A text the office keeps for all staff, with {이름}, {담당자} and {담당자번호}. id: how the office names it in a link. */
export type OfficeText = { id: string; label: string; text: string };
export type LeadList = { userId: number; userName: string; people: Lead[]; /** None from an office before 2026-12-29. */ texts: OfficeText[] };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

const absentIn = (value: unknown): { absent?: Absent } =>
  isObject(value) && (value.round === 1 || value.round === 2 || value.round === 3) && /^\d{4}-\d{2}-\d{2}$/.test(text(value.on)) ? { absent: { round: value.round, on: text(value.on) } } : {};
/** Of somebody with several applications: the latest. */
export const absentOf = (lead: Lead): Absent | null => lead.rows.flatMap((row) => row.absent ?? []).sort((a, b) => b.on.localeCompare(a.on) || b.round - a.round)[0] ?? null;
/** Where they came from, as the application says that they are written to about: the one with 부재중, else the latest. */
export const viaOf = (lead: Lead): string | null => {
  const at = absentOf(lead);
  return ((at && lead.rows.find((row) => row.absent && row.absent.on === at.on && row.absent.round === at.round)) ?? lead.rows[0]).via ?? null;
};
/** In a text: becomes "당근 통해서", and goes without a trace when nobody knows where they came from. */
export const VIA_TOKEN = "{대분류 통해서}";
export const fillVia = (text: string, via: string | null) => (via ? text.replaceAll(VIA_TOKEN, () => `${via} 통해서`) : text.replaceAll(`${VIA_TOKEN} `, "").replaceAll(VIA_TOKEN, ""));

/** The office's text for that round, by its id. */
export const absentTextId = (round: Absent["round"]) => `absent${round}`;
export const isAbsentText = (id: string) => /^absent[123]$/.test(id);

/** null when the answer is not the expected shape: people missing from half a list would look like people who left. */
export function parseLeads(body: unknown): LeadList | null {
  if (!isObject(body) || body.ok !== true || body.api !== 1 || !isObject(body.user) || typeof body.user.id !== "number" || !Array.isArray(body.people)) return null;
  const people: Lead[] = [];
  for (const item of body.people) {
    if (!isObject(item) || !text(item.name) || !Array.isArray(item.rows)) return null;
    const rows: Lead["rows"] = [];
    for (const row of item.rows) {
      if (!isObject(row) || !text(row.id) || !Object.hasOwn(LEAD_KINDS, text(row.kind))) return null;
      rows.push({ id: text(row.id), kind: text(row.kind) as LeadKind, status: text(row.status) || "상태 없음", next: /^\d{4}-\d{2}-\d{2}$/.test(text(row.next)) ? text(row.next) : null, ...absentIn(row.absent), ...(text(row.via) && { via: text(row.via).slice(0, 20) }) });
    }
    if (rows.length === 0) return null;
    people.push({ name: text(item.name), last4: /^\d{4}$/.test(text(item.last4)) ? text(item.last4) : "", mid4: /^\d{4}$/.test(text(item.mid4)) ? text(item.mid4) : "", agreed: item.agreed === true, rows });
  }
  const texts = (Array.isArray(body.texts) ? body.texts : []).flatMap((item): OfficeText[] =>
    isObject(item) && /^\w{1,30}$/.test(text(item.id)) && text(item.label) && text(item.text) && text(item.text).length <= 2000 ? [{ id: text(item.id), label: text(item.label).slice(0, 20), text: text(item.text) }] : [],
  );
  return { userId: body.user.id, userName: text(body.user.name), people, texts };
}

/** The most people the office takes a memo for at once. */
export const MEMO_MOST = 200;
export const MEMO_LENGTH = 2000;

export const numberOf = ({ mid4, last4 }: Lead) => (mid4 ? `${mid4}-${last4}` : last4);

/**
 * How alike a KakaoTalk name is. same: name and number. name: the name, and no number to compare. number: the name, but
 * another number. near: the number, and the name nearly. family: the name with 어머니 or the like, so probably somebody else.
 */
export type Alike = "same" | "name" | "number" | "near" | "family";
export const ALIKE: Record<Alike, string> = {
  same: "이름과 번호가 같아요",
  name: "이름만 같아요 (번호는 맞춰 보지 못함)",
  number: "이름은 같은데 번호가 달라요",
  near: "번호는 같은데 이름이 조금 달라요",
  family: "가족이거나 소개한 사람일 수 있어요",
};
/** What a search for new friends came to. rowId: any row of that person in the office's list. */
export type FindResult = { found: { rowId: string; name: string; kakaoName: string }[]; /** Friends here already whose name and number fit, but nobody tied them. */ there: { rowId: string; name: string }[]; missed: { rowId: string; name: string }[]; /** Friends' names that are not sure enough to add. */ doubtful: string[]; /** Came up in the search, but the name says somebody else, or is written in a way not known here. */ others: string[]; /** Found, but their names could not be read at all. */ unreadable: number };
export type Candidate = { kakaoName: string; alike: Alike };

/** linked: tied to that friend. sure: name and number are the same and nobody else it could be, so it is tied by itself (linkSure). maybe: a person has to look. */
export type LeadMatch =
  | { state: "linked"; kakaoName: string }
  | { state: "sure"; kakaoName: string }
  | { state: "maybe"; candidates: Candidate[]; /** Linked before, but that friend is not there any more, was not for a while, or another one has the name too. */ lost: string | null }
  | { state: "none" };

const ORDER: Alike[] = ["same", "near", "name", "number", "family"];
const MAX_CANDIDATES = 5;
const alikeOf = (kakaoName: string, name: string, how: PayerMatch["how"]): Alike =>
  how === "misread" ? "near" : !isCalled(kakaoName, name) ? "family" : how === "sure" ? "same" : how;

/** The friend's name has this person's name and number. */
export const isSame = (lead: Lead, kakaoName: string) => matchesOf([lead], [kakaoName])[0].some(({ how }) => alikeOf(kakaoName, lead.name, how) === "same");

/**
 * What to look somebody up by in KakaoTalk's search, the way this staff member writes friends' names first: "홍길동5678",
 * "홍길동1234", "홍길동 5678" or "홍길동 1234". With no friend to learn from, that order.
 */
export function searchTexts(leads: readonly Lead[], friendNames: readonly string[]): (lead: Lead) => string[] {
  const ways = [
    ({ name, mid4 }: Lead) => mid4 && name + mid4,
    ({ name, last4 }: Lead) => last4 && name + last4,
    ({ name, mid4 }: Lead) => mid4 && `${name} ${mid4}`,
    ({ name, last4 }: Lead) => last4 && `${name} ${last4}`,
  ];
  const used = ways.map(() => 0);
  matchLeads(leads, friendNames, new Map()).forEach((match, index) => {
    if (match.state !== "sure") return;
    const way = ways.findIndex((text) => text(leads[index]) && match.kakaoName.includes(text(leads[index])));
    if (way >= 0) used[way]++;
  });
  const order = ways.map((text, way) => ({ text, used: used[way] })).sort((a, b) => b.used - a.used);
  return (lead) => order.map(({ text }) => text(lead)).filter(Boolean);
}

/** The name every linked row of this person has; null when there is none, or they disagree (the office joined two people). */
export function linkOf(lead: Lead, links: ReadonlyMap<string, string>): string | null {
  const names = new Set(lead.rows.flatMap((row) => links.get(row.id) ?? []));
  return names.size === 1 ? [...names][0] : null;
}

/**
 * Same order as leads. friendNames: with a name twice when two friends have it. links: row id -> KakaoTalk name.
 * gone: linked names whose friend was removed since; one of that name now may be somebody else.
 * refused: `${row id} ${KakaoTalk name}` of ties that staff took back: that friend is not this person.
 */
export function matchLeads(leads: readonly Lead[], friendNames: readonly string[], links: ReadonlyMap<string, string>, gone: ReadonlySet<string> = new Set(), refused: ReadonlySet<string> = new Set()): LeadMatch[] {
  const times = new Map<string, number>();
  for (const name of friendNames) times.set(name, (times.get(name) ?? 0) + 1);
  const linked = leads.map((lead) => linkOf(lead, links));
  // One friend for two people: nobody can say whose it is until a person looks.
  const holders = new Map<string, number>();
  for (const name of linked) if (name !== null) holders.set(name, (holders.get(name) ?? 0) + 1);
  const isThere = (name: string) => times.get(name) === 1 && !gone.has(name);
  const holds = linked.map((name) => name !== null && isThere(name) && holders.get(name) === 1);
  const taken = new Set(linked.filter((_, index) => holds[index]));

  const found = matchesOf(leads, [...times.keys()]).map((matches, index) =>
    matches
      .filter(({ kakaoName }) => !taken.has(kakaoName))
      .map(({ kakaoName, how }): Candidate => ({ kakaoName, alike: alikeOf(kakaoName, leads[index].name, how) }))
      // With the whole number known, a friend with another one is somebody else of that name.
      .filter(({ kakaoName, alike }) => !(alike === "number" && leads[index].mid4) && !leads[index].rows.some((row) => refused.has(`${row.id} ${kakaoName}`)))
      .sort((a, b) => ORDER.indexOf(a.alike) - ORDER.indexOf(b.alike)),
  );
  const claims = new Map<string, number>();
  found.forEach((candidates, index) => {
    if (holds[index]) return;
    for (const { kakaoName, alike } of candidates) if (alike === "same") claims.set(kakaoName, (claims.get(kakaoName) ?? 0) + 1);
  });
  return leads.map((lead, index): LeadMatch => {
    const name = linked[index];
    if (name !== null && holds[index]) return { state: "linked", kakaoName: name };
    const lost = name !== null && !isThere(name) ? name : null;
    const candidates = found[index];
    const same = candidates.filter(({ alike }) => alike === "same");
    // The friend it was tied to had this name and number too: staff only wrote the KakaoTalk name anew.
    const renamed = lost !== null && isSame(lead, lost);
    if ((!lost || renamed) && same.length === 1 && claims.get(same[0].kakaoName) === 1 && times.get(same[0].kakaoName) === 1) return { state: "sure", kakaoName: same[0].kakaoName };
    return candidates.length > 0 || lost !== null ? { state: "maybe", candidates: candidates.slice(0, MAX_CANDIDATES), lost } : { state: "none" };
  });
}

/**
 * What to look over at once. near, name: one friend is likely and nobody else on the list could be meant. near is
 * ticked one by one all the same: "김길동 5678" may be another person than 홍길동 with 5678. pick: a person has to choose which of the candidates it is, if any.
 */
export type QuickKind = "near" | "name" | "pick";
export type QuickCheck = { /** In matches. */ index: number; kind: QuickKind; candidates: Candidate[] };

/**
 * Near enough to be offered with a tick. Not "김철수 5555 (소개)홍길동 1234", who is 김철수, nor "홍길둥 1234 어머니":
 * with the word before the number spelled right, the friend must be called so. And not a name with some other number.
 */
function plainly({ name, last4, mid4 }: Lead, { kakaoName, alike }: Candidate): boolean {
  // NFKC: also "５６７８".
  if ((kakaoName.normalize("NFKC").match(/\d{4,}/g) ?? []).some((number) => alike === "name" || (number !== last4 && number !== mid4))) return false;
  if (alike === "name") return true;
  if (alike !== "near" || !last4) return false;
  const text = kakaoName.normalize("NFC");
  const at = text.search(new RegExp(`(?<!\\d)(${mid4 ? `${last4}|${mid4}` : last4})(?!\\d)`));
  const word = at < 0 ? null : /(\p{L}+)([^\p{L}\d]*)$/u.exec(text.slice(0, at));
  if (!word || Math.abs(word[1].length - name.normalize("NFC").length) > 1) return false;
  return isCalled(text.slice(0, word.index) + name + word[2] + text.slice(at), name);
}

/** matches: of these leads, in the same order. */
export function quickChecks(leads: readonly Lead[], matches: readonly LeadMatch[], friendNames: readonly string[]): QuickCheck[] {
  const times = new Map<string, number>();
  for (const name of friendNames) times.set(name, (times.get(name) ?? 0) + 1);
  const likely = (candidates: readonly Candidate[]) => candidates.filter(({ alike }) => alike === "same" || alike === "near" || alike === "name");
  const claims = new Map<string, number>();
  const claim = (name: string) => claims.set(name, (claims.get(name) ?? 0) + 1);
  for (const match of matches) {
    if (match.state === "sure") claim(match.kakaoName);
    if (match.state === "maybe") for (const { kakaoName } of likely(match.candidates)) claim(kakaoName);
  }
  const sure = new Set(matches.flatMap((match) => (match.state === "sure" ? [match.kakaoName] : [])));
  return matches.flatMap((match, index): QuickCheck[] => {
    if (match.state !== "maybe") return [];
    // Two friends of one name cannot be told apart, and a friend who is surely somebody else is not this one.
    const candidates = match.candidates.filter(({ kakaoName }) => times.get(kakaoName) === 1 && !sure.has(kakaoName));
    if (candidates.length === 0) return [];
    // Counted before leaving any out: with a second one like them, a person chooses.
    const [first, ...more] = likely(match.candidates);
    const alone = first && more.length === 0 && candidates.includes(first) && claims.get(first.kakaoName) === 1 && match.lost === null;
    return alone && plainly(leads[index], first) ? [{ index, kind: first.alike === "near" ? "near" : "name", candidates: [first] }] : [{ index, kind: "pick", candidates }];
  });
}
