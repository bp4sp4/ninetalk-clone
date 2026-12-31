// Which KakaoTalk friend is which student who paid on the SD site. Staff save friends as "등사복)홍길동 1234 고졸 당근":
// what they study, name, last four digits of the phone, notes (often who introduced them).
/** mid4: the middle four digits, where they are known. Some staff save friends with those: "홍길동5678/당근/고졸". */
export type Payer = { id: number; name: string; last4: string; mid4?: string };

/**
 * sure: name and number are the same. name: the name is the same and there is no number to compare.
 * number: the name is the same, the number is not. misread: the number is the same and the name nearly (read off the
 * screen), or the name stands behind another word ("김철수 5555 소개 홍길동 1234" is 김철수).
 */
export type PayerMatch = { payer: Payer; how: "sure" | "name" | "number" | "misread" };

const LETTER = /\p{L}/u;
/** Right after the name, with no word between ("홍길동 어머니 1234" is not 홍길동): 1234, 010-5678-1234. */
const NUMBER_AFTER = /^[^\p{L}\d]*(?:01\d[- ]?\d{3,4}[- ]?)?(\d{4})(?!\d)/u;
/** Middle and last four digits: 010-5678-1234, 5678-1234. */
const BOTH_AFTER = /^[^\p{L}\d]*(01\d[- ]?)?(\d{4})[- ]?(\d{4})(?!\d)/u;
const NUMBER_BEFORE = /(?<!\d)(\d{4})[^\p{L}\d]*$/u;

const plain = (text: string) => text.normalize("NFC").toLowerCase().trim();

/**
 * A friend's name, and the same without what comes before it: "등사복)", "[사복] ". One word without digits only: in
 * "김철수 5555 (소개)홍길동 1234" the friend is 김철수.
 */
type Label = { text: string; label: string };
/**
 * What staff write before a name without a bracket: "당근 홍길동 5678 고졸". Only words that are nobody's name ("사복" could be),
 * and right against the name only with a number behind it, as a lost space reads. The same words as Label in KakaoPick.cs.
 */
const TAGS = "(?:(?:당근마켓|당근|맘카페|네이버|인스타그램|인스타|페이스북|페북|카카오|구글|토스|틱톡|캐시워크|캐시슬라이드|바로취업|블로그|유튜브|등사복|등보육|고졸|대졸)(?:[\\s/_.,·|-]+|(?=(?!마켓|그램|뱅크|페이|스토리|쇼핑)[가-힣]{2,4}[^\\p{L}\\d]*\\d{4})))+";
const TAGS_FIRST = new RegExp(`^${TAGS}(?=[\\p{L}(\\[（【])`, "u");
const labelOf = (kakaoName: string): Label => {
  const text = plain(kakaoName);
  return { text, label: text.replace(TAGS_FIRST, "").replace(/^[^)\]）】\s\d]*[)\]）】]\s*/, "") };
};

/**
 * What to call a friend in a text, from the KakaoTalk name: "등사복)홍길동 1234 고졸" -> "홍길동", "ㄱ홍길동 팀장님" -> "홍길동 팀장".
 * Without 님 at the end, because the texts say "{이름}님".
 */
export function callName(kakaoName: string): string {
  const name = kakaoName.normalize("NFC").trim();
  // Only with a number, as staff write friends: "토스 고객센터" is no 고객센터.
  const label = (/\d{4}/.test(name) ? name.replace(TAGS_FIRST, "") : name).replace(/^[(\[（【]?[^()[\]（）【】\s\d]*[)\]）】]\s*(?=\S)/, "");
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

function compare({ text, label }: Label, { name: payerName, last4, mid4 = "" }: Payer): PayerMatch["how"] | null {
  const name = plain(payerName);
  if (!name) return null;
  let best: "name" | "number" | "misread" | null = null;
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    const before = text.slice(0, at);
    const after = text.slice(at + name.length);
    // A word of its own: "김민준" is not in "김민준서".
    const labelled = text.length - label.length === at;
    if ((!labelled && LETTER.test(before.at(-1) ?? "")) || LETTER.test(after[0] ?? "")) continue;
    // Behind another word it may be who introduced this friend.
    const first = !LETTER.test(before) || labelled;
    const number = NUMBER_AFTER.exec(after)?.[1];
    const [, area, middle, end] = BOTH_AFTER.exec(after) ?? [];
    const one = number ?? NUMBER_BEFORE.exec(before)?.[1];
    const both = middle === mid4 && end === last4;
    // A whole number has to be the same in both parts.
    const whole = mid4 !== "" && middle !== undefined;
    const sameNumber = last4 !== "" && (whole ? both : one !== undefined && (one === last4 || one === mid4));
    // "1234 2026": the last four digits and a year, or somebody else with 010-1234-2026. A person has to look.
    if (first && whole && !both && !area && (middle === last4 || middle === mid4)) return "misread";
    if (first) return sameNumber ? "sure" : (number || whole) && last4 ? "number" : "name";
    if (sameNumber) best = "misread";
  }
  if (best) return best;
  for (const wanted of [last4, mid4]) {
    const number = wanted && label.includes(wanted) ? new RegExp(`(?<!\\d)${wanted}(?!\\d)`).exec(label) : null;
    if (number && inOrder(name.replace(/\s/g, ""), label.slice(0, number.index).replace(/\s/g, "")) * 2 >= name.length) return "misread";
  }
  return null;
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

/** For each person, the friends whose KakaoTalk name is like theirs. */
export function matchesOf(people: readonly { name: string; last4: string; mid4?: string }[], friendNames: readonly string[]): { kakaoName: string; how: PayerMatch["how"] }[][] {
  const friends = friendNames.map((kakaoName) => ({ kakaoName, label: labelOf(kakaoName) }));
  // Thousands of people and of friends: only friends with the name or one of the numbers in theirs are looked at closely.
  const byNumber = new Map<string, Set<number>>();
  friends.forEach(({ label }, index) => {
    for (const number of label.text.match(/(?<!\d)\d{4}(?!\d)/g) ?? []) byNumber.set(number, (byNumber.get(number) ?? new Set()).add(index));
  });
  return people.map(({ name, last4, mid4 = "" }) => {
    const wanted = plain(name);
    if (!wanted) return [];
    const numbers = [byNumber.get(last4), byNumber.get(mid4)];
    return friends.flatMap(({ kakaoName, label }, index) => {
      if (!label.text.includes(wanted) && !numbers.some((having) => having?.has(index))) return [];
      const how = compare(label, { id: 0, name, last4, mid4 });
      return how ? [{ kakaoName, how }] : [];
    });
  });
}

/** Said right after the name, it is somebody else: "홍길동 어머니". */
const RELATIVE = /^\s*(어머니|아버지|어머|아버|부모|엄마|아빠|남편|아내|보호자|학부모|이모|삼촌|언니|오빠|누나|형|동생|딸|아들|친구|소개|지인)/;
/** Said anywhere else, it is somebody of the family: "홍길동(어머니)", "홍길동 1234 와이프", "[엄마]홍길동". */
const FAMILY = /어머니|어머님|아버지|아버님|엄마|아빠|부모|남편|와이프|배우자|보호자|할머니|할아버지|모친|부친|동생|삼촌|언니|오빠|누나|아들|시누이|(?<!\p{L})(아내|신랑|신부|이모|고모|며느리|사위|장모|장인|처남|처제|형부|형수|매형|조카|가족|자녀|친?형님?(?!\p{L}))|딸님?(?!\p{L})/u;
/** Names in a row are a group chat: "홍길동, 김철수". */
const MORE_NAMES = /^\s*[,，&]\s*\p{L}/u;
/**
 * The friend is called this: "등사복)홍길동 1234 고졸" is 홍길동; "홍길동 어머니" and "김철수 5555 (소개)홍길동" are not.
 * The PC program looks a student without a KakaoTalk name up by the same rule (KakaoNames.Called in KakaoPick.cs).
 */
export function isCalled(kakaoName: string, name: string): boolean {
  const wanted = plain(name);
  if (!wanted || !plain(kakaoName).includes(wanted)) return false;
  const { text, label } = labelOf(kakaoName);
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
    const before = text.slice(0, at);
    const after = text.slice(at + wanted.length);
    const labelled = text.length - label.length === at;
    if ((!labelled && LETTER.test(before.at(-1) ?? "")) || LETTER.test(after[0] ?? "") || RELATIVE.test(after)) continue;
    if (FAMILY.test(before) || FAMILY.test(after) || MORE_NAMES.test(after)) continue;
    if (!LETTER.test(before) || labelled) return true;
  }
  return false;
}

/**
 * Why a student without a KakaoTalk name must not be looked up by name, or null: the one friend of that name may be
 * somebody else. people: every student known, also those who finished.
 */
export function nameDoubts(people: readonly { id: number; name: string }[], links: ReadonlyMap<number, string>, friendNames: readonly string[], payers: readonly Payer[]) {
  const linked = [...links];
  const friends = friendNames.map(plain);
  const byName = new Map<string, Set<number>>();
  for (const { id, name } of [...people, ...payers]) byName.set(plain(name), (byName.get(plain(name)) ?? new Set()).add(id));
  const payerById = new Map(payers.map((payer) => [payer.id, payer]));
  return ({ id, name }: { id: number; name: string }): string | null => {
    if (linked.some(([other, kakaoName]) => other !== id && isCalled(kakaoName, name))) return "이름이 같은 다른 학생이 카톡 친구와 연결되어 있어요. 카톡 이름을 넣어 주세요.";
    if ([...(byName.get(plain(name)) ?? [])].some((other) => other !== id)) return "이름이 같은 학생이 또 있어 엉뚱한 사람에게 갈 수 있어요. 카톡 이름을 넣어 주세요.";
    const payer = payerById.get(id);
    const hows = payer ? friends.filter((friend) => friend.includes(plain(name)) && isCalled(friend, name)).map((friend) => compare(labelOf(friend), payer)) : [];
    return hows.includes("number") && !hows.includes("sure") ? "이름이 같은 카톡 친구의 전화번호 뒷자리가 이 학생과 달라요. 맞는 친구면 카톡 이름으로 넣어 주세요." : null;
  };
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
