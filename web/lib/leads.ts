// The people a staff member looks after in the office's 영업팀 workspace ("내 담당"), and which KakaoTalk friend each one is.
import { isCalled, matchesOf, type PayerMatch } from "./payers.ts";

export const LEAD_KINDS = { hakjeom: "학점은행제", cert: "민간자격증", nationwide: "전국실습반" } as const;
export type LeadKind = keyof typeof LEAD_KINDS;

export type Lead = {
  name: string;
  /** Last four digits of the phone, "" when the office has none. */
  last4: string;
  /** The office has a record that they agreed to advertising messages. */
  agreed: boolean;
  /** Latest first; at least one. next: the day staff planned to get in touch. */
  rows: { id: string; kind: LeadKind; status: string; next: string | null }[];
};
export type LeadList = { userId: number; userName: string; people: Lead[] };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** null when the answer is not the expected shape: people missing from half a list would look like people who left. */
export function parseLeads(body: unknown): LeadList | null {
  if (!isObject(body) || body.ok !== true || body.api !== 1 || !isObject(body.user) || typeof body.user.id !== "number" || !Array.isArray(body.people)) return null;
  const people: Lead[] = [];
  for (const item of body.people) {
    if (!isObject(item) || !text(item.name) || !Array.isArray(item.rows)) return null;
    const rows: Lead["rows"] = [];
    for (const row of item.rows) {
      if (!isObject(row) || !text(row.id) || !Object.hasOwn(LEAD_KINDS, text(row.kind))) return null;
      rows.push({ id: text(row.id), kind: text(row.kind) as LeadKind, status: text(row.status) || "상태 없음", next: /^\d{4}-\d{2}-\d{2}$/.test(text(row.next)) ? text(row.next) : null });
    }
    if (rows.length === 0) return null;
    people.push({ name: text(item.name), last4: /^\d{4}$/.test(text(item.last4)) ? text(item.last4) : "", agreed: item.agreed === true, rows });
  }
  return { userId: body.user.id, userName: text(body.user.name), people };
}

/**
 * How alike a KakaoTalk name is. same: name and number. name: the name, and no number to compare. number: the name, but
 * another number. near: the number, and the name nearly. family: the name with 어머니 or the like, so probably somebody else.
 */
export type Alike = "same" | "name" | "number" | "near" | "family";
export const ALIKE: Record<Alike, string> = {
  same: "이름과 번호가 같아요",
  name: "이름만 같아요 (카톡 이름에 번호 없음)",
  number: "이름은 같은데 번호가 달라요",
  near: "번호는 같은데 이름이 조금 달라요",
  family: "가족이거나 소개한 사람일 수 있어요",
};
export type Candidate = { kakaoName: string; alike: Alike };

/** linked: staff said who it is. sure: nobody else it could be, but not confirmed yet. maybe: a person has to look. */
export type LeadMatch =
  | { state: "linked"; kakaoName: string }
  | { state: "sure"; kakaoName: string }
  | { state: "maybe"; candidates: Candidate[]; /** Linked before, but that friend is not there any more, was not for a while, or another one has the name too. */ lost: string | null }
  | { state: "none" };

const ORDER: Alike[] = ["same", "near", "name", "number", "family"];
const MAX_CANDIDATES = 5;
const alikeOf = (kakaoName: string, name: string, how: PayerMatch["how"]): Alike =>
  how === "misread" ? "near" : !isCalled(kakaoName, name) ? "family" : how === "sure" ? "same" : how;

/** The name every linked row of this person has; null when there is none, or they disagree (the office joined two people). */
export function linkOf(lead: Lead, links: ReadonlyMap<string, string>): string | null {
  const names = new Set(lead.rows.flatMap((row) => links.get(row.id) ?? []));
  return names.size === 1 ? [...names][0] : null;
}

/**
 * Same order as leads. friendNames: with a name twice when two friends have it. links: row id -> KakaoTalk name.
 * gone: linked names whose friend was removed since; one of that name now may be somebody else.
 */
export function matchLeads(leads: readonly Lead[], friendNames: readonly string[], links: ReadonlyMap<string, string>, gone: ReadonlySet<string> = new Set()): LeadMatch[] {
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
      .sort((a, b) => ORDER.indexOf(a.alike) - ORDER.indexOf(b.alike)),
  );
  const claims = new Map<string, number>();
  found.forEach((candidates, index) => {
    if (holds[index]) return;
    for (const { kakaoName, alike } of candidates) if (alike === "same") claims.set(kakaoName, (claims.get(kakaoName) ?? 0) + 1);
  });
  return leads.map((_, index): LeadMatch => {
    const name = linked[index];
    if (name !== null && holds[index]) return { state: "linked", kakaoName: name };
    const lost = name !== null && !isThere(name) ? name : null;
    const candidates = found[index];
    const same = candidates.filter(({ alike }) => alike === "same");
    if (!lost && same.length === 1 && claims.get(same[0].kakaoName) === 1 && times.get(same[0].kakaoName) === 1) return { state: "sure", kakaoName: same[0].kakaoName };
    return candidates.length > 0 || lost !== null ? { state: "maybe", candidates: candidates.slice(0, MAX_CANDIDATES), lost } : { state: "none" };
  });
}
