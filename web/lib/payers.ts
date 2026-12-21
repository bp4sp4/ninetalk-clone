// Which KakaoTalk friend is which student who paid on the SD site. Staff save friends as "등사복)홍길동 1234 고졸 당근":
// what they study, name, last four digits of the phone, notes (often who introduced them).
export type Payer = { id: number; name: string; last4: string };

/**
 * sure: name and number are the same. name: the name is the same and there is no number to compare.
 * number: the name is the same, the number is not. misread: the number is the same and the name nearly (read off the
 * screen), or the name stands behind another word ("김철수 5555 소개 홍길동 1234" is 김철수).
 */
export type PayerMatch = { payer: Payer; how: "sure" | "name" | "number" | "misread" };

const LETTER = /\p{L}/u;
/** Right after the name, with no word between ("홍길동 어머니 1234" is not 홍길동): 1234, 010-5678-1234. */
const NUMBER_AFTER = /^[^\p{L}\d]*(?:01\d[- ]?\d{3,4}[- ]?)?(\d{4})(?!\d)/u;
const NUMBER_BEFORE = /(?<!\d)(\d{4})[^\p{L}\d]*$/u;

const plain = (text: string) => text.normalize("NFC").toLowerCase().trim();

/**
 * A friend's name, and the same without what comes before it: "등사복)", "[사복] ". One word without digits only: in
 * "김철수 5555 (소개)홍길동 1234" the friend is 김철수.
 */
type Label = { text: string; label: string };
const labelOf = (kakaoName: string): Label => {
  const text = plain(kakaoName);
  return { text, label: text.replace(/^[^)\]）】\s\d]*[)\]）】]\s*/, "") };
};

/**
 * What to call a friend in a text, from the KakaoTalk name: "등사복)홍길동 1234 고졸" -> "홍길동", "ㄱ홍길동 팀장님" -> "홍길동 팀장".
 * Without 님 at the end, because the texts say "{이름}님".
 */
export function callName(kakaoName: string): string {
  const name = kakaoName.normalize("NFC").trim();
  const label = name.replace(/^[(\[（【]?[^()[\]（）【】\s\d]*[)\]）】]\s*(?=\S)/, "");
  const called = label
    .replace(/^[^\p{L}]+/u, "")
    .replace(/^[ㄱ-ㅎㅏ-ㅣ]+[\s._-]*(?=[가-힣])/, "") // a mark to sort the friend list by
    .split(/[\d(\[（【/]/)[0]
    .replace(/[^\p{L}\p{N}]+$/u, "")
    .replace(/^([가-힣]{2,4})(?<!아저|아가)\s?씨(?:\s?님)?(?=\s|$)/, "$1") // "홍길동씨", "홍길동씨 어머니"
    .replace(/(?<=\S)\s*님$/, "");
  return called || name;
}

const TITLE = /^(어머니|아버지|어머|아버|부모|엄마|아빠|남편|아내|보호자|학부모|선생|교수|원장|대표|사장|실장|부장|차장|과장|팀장|대리|주임|이사|소장|센터장|매니저|이모|삼촌|언니|오빠|누나|형)$/;
/** Not a plain Korean name, alone or with a title: worth a look before "{이름}님" goes out ("홍길동 고졸", "김씨"). */
export function oddName(called: string): boolean {
  const [name, title, ...more] = called.split(/\s+/);
  return !/^[가-힣]{2,4}$/.test(name) || (name.endsWith("씨") && name !== "아저씨") || more.length > 0 || (title !== undefined && !TITLE.test(title));
}

/** How many letters of a are in b in the same order. */
function inOrder(a: string, b: string): number {
  let row = new Array<number>(b.length + 1).fill(0);
  for (const x of a) row = row.reduce<number[]>((next, above, i) => [...next, i === 0 ? 0 : x === b[i - 1] ? row[i - 1] + 1 : Math.max(above, next[i - 1])], []);
  return row[b.length];
}

function compare({ text, label }: Label, { name: payerName, last4 }: Payer): PayerMatch["how"] | null {
  const name = plain(payerName);
  if (!name) return null;
  let best: "name" | "number" | "misread" | null = null;
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    const before = text.slice(0, at);
    const after = text.slice(at + name.length);
    // A word of its own: "김민준" is not in "김민준서".
    if (LETTER.test(before.at(-1) ?? "") || LETTER.test(after[0] ?? "")) continue;
    // Behind another word it may be who introduced this friend.
    const first = !LETTER.test(before) || text.length - label.length === at;
    const number = NUMBER_AFTER.exec(after)?.[1];
    const sameNumber = last4 !== "" && (number ?? NUMBER_BEFORE.exec(before)?.[1]) === last4;
    if (first) return sameNumber ? "sure" : number && last4 ? "number" : "name";
    if (sameNumber) best = "misread";
  }
  if (best) return best;
  const number = last4 && label.includes(last4) ? new RegExp(`(?<!\\d)${last4}(?!\\d)`).exec(label) : null;
  if (!number) return null;
  const read = label.slice(0, number.index).replace(/\s/g, "");
  return inOrder(name.replace(/\s/g, ""), read) * 2 >= name.length ? "misread" : null;
}

const ORDER = ["sure", "name", "number", "misread"] as const;

export function findPayer(kakaoName: string, payers: Payer[]): PayerMatch | null {
  const label = labelOf(kakaoName);
  let best: PayerMatch | null = null;
  for (const payer of payers) {
    const how = compare(label, payer);
    if (how && (!best || ORDER.indexOf(how) < ORDER.indexOf(best.how))) best = { payer, how };
    if (how === "sure") break;
  }
  return best;
}

export type Offer = { id: number; name: string; kakaoName: string; /** The number is the same too, not only the name. */ sure: boolean };

/**
 * Students and the one KakaoTalk friend each is: same name and number, or else the bare name when only one student,
 * one friend and one payer have it. Offered for linking, never linked without a look.
 */
export function friendsOfStudents(students: { id: number; name: string; kakaoName: string | null }[], friendNames: string[], payers: Payer[]): Offer[] {
  const count = (names: string[]) => names.reduce((map, name) => map.set(name, (map.get(name) ?? 0) + 1), new Map<string, number>());
  const inFriends = count(friendNames);
  const inStudents = count(students.map((student) => student.name));
  const inPayers = count(payers.map((payer) => payer.name));
  const taken = new Set(students.map((student) => student.kakaoName));
  const payerById = new Map(payers.map((payer) => [payer.id, payer]));
  const friends = friendNames.map((name) => ({ name, label: labelOf(name) }));
  const offers = students.flatMap(({ id, name, kakaoName }): Offer[] => {
    if (kakaoName) return [];
    const payer = payerById.get(id);
    const same = payer ? friends.filter((friend) => compare(friend.label, payer) === "sure") : [];
    if (same.length > 0) return same.length === 1 ? [{ id, name, kakaoName: same[0].name, sure: true }] : [];
    const alone = inStudents.get(name) === 1 && inFriends.get(name) === 1 && (inPayers.get(name) ?? 0) <= 1;
    return alone ? [{ id, name, kakaoName: name, sure: false }] : [];
  });
  // Two students on one friend: a person decides.
  const times = count(offers.map((offer) => offer.kakaoName));
  return offers.filter((offer) => times.get(offer.kakaoName) === 1 && !taken.has(offer.kakaoName));
}
