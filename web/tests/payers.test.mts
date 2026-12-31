import assert from "node:assert/strict";
import { test } from "node:test";
import { callName, findPayer, friendsOfStudents, isCalled, nameDoubts, oddName } from "../lib/payers.ts";
import { parseSnapshot } from "../lib/sd/types.ts";

const payers = [
  { id: 1, name: "홍길동", last4: "1234" },
  { id: 2, name: "김민준", last4: "5678" },
  { id: 3, name: "김민준", last4: "9999" },
  { id: 4, name: "이예시", last4: "" },
  { id: 5, name: "Nguyen Van", last4: "4321" },
];
const find = (name: string) => {
  const match = findPayer(name, payers);
  return match && [match.payer.id, match.how];
};

test("a friend is a payer by name and number", () => {
  assert.deepEqual(find("등사복)홍길동 1234 고졸 당근"), [1, "sure"]);
  assert.deepEqual(find("홍길동1234"), [1, "sure"]); // the space is lost when read off the screen
  assert.deepEqual(find("홍길동 1234".normalize("NFD")), [1, "sure"]);
  assert.deepEqual(find("등보육)김민준 9999 ? 당근"), [3, "sure"]); // the number tells people of one name apart
  assert.deepEqual(find("nguyen van 4321"), [5, "sure"]);
  assert.deepEqual(find("2026 홍길동 1234"), [1, "sure"]);
  assert.deepEqual(find("0512)홍길동 1234"), [1, "sure"]);
  assert.deepEqual(find("[사복] 홍길동 1234"), [1, "sure"]);
  assert.deepEqual(find("1234 홍길동"), [1, "sure"]);
  assert.deepEqual(find("【등사복】홍길동 1234"), [1, "sure"]);
  assert.deepEqual(find("홍길동 010-5555-1234"), [1, "sure"]);
});

test("a friend that may be a payer is marked, not trusted", () => {
  assert.deepEqual(find("홍길동"), [1, "name"]);
  assert.deepEqual(find("이예시 7777"), [4, "name"]); // no phone on the SD site
  assert.deepEqual(find("등사복)홍길동 7777 고졸"), [1, "number"]);
  assert.deepEqual(find("등사목)홍길0믈 1234 고졸"), [1, "misread"]);
  assert.deepEqual(find("홍 길 동 1234"), [1, "misread"]);
  assert.deepEqual(find("홍길동 010-1234-5555"), [1, "number"]); // only the last four digits count
  assert.notEqual(find("홍길동 어머니 1234")?.[1], "sure");
  assert.deepEqual(find("등사복)박하나 5189 고졸 홍길동 1234"), [1, "misread"]); // introduced by a payer, with the number
  for (const name of ["박하나 5189 고졸/홍길동 1234", "박하나 5189 (소개)홍길동 1234", "박하나/홍길동 1234", "박하나5189)홍길동 1234"]) {
    assert.deepEqual(find(name), [1, "misread"], name);
    assert.deepEqual(friendsOfStudents([{ id: 1, name: "홍길동", kakaoName: null }], [name], payers), [], name);
  }
  assert.deepEqual(find("등사복)김민준 5678 고졸 홍길동 1234"), [2, "sure"]); // both paid: the first one is the friend
  assert.deepEqual(find("사복 홍길동 1234"), [1, "misread"]); // 사복 may be a name too
});

test("somebody else is not a payer", () => {
  assert.equal(find("등사복)박하나 5189 4년제 홍길동"), null); // introduced by a payer
  assert.equal(find("등사복)박하나 4년제 홍길동"), null);
  assert.equal(find("박하나 소개 홍길동"), null);
  assert.equal(find("등사복)박하나 5189 고졸 홍길동 7777"), null);
  assert.equal(find(" "), null);
  assert.equal(findPayer("홍길동", [{ id: 1, name: "", last4: "" }]), null);
  assert.equal(find("홍길동어머니 7777"), null);
  assert.equal(find("박하나 1234"), null); // the same number by chance
  assert.equal(find("박하나"), null);
  assert.equal(find(""), null);
});

test("students are offered the one friend they surely are", () => {
  const students = [
    { id: 1, name: "홍길동", kakaoName: null },
    { id: 2, name: "김민준", kakaoName: null },
    { id: 4, name: "이예시", kakaoName: null },
    { id: 5, name: "Nguyen Van", kakaoName: "베트남" },
  ];
  const offered = (friends: string[], known = payers) => friendsOfStudents(students, friends, known).map((item) => [item.id, item.kakaoName]);
  assert.deepEqual(offered(["등사복)홍길동 1234 고졸", "이예시", "등사복)김민준 7777", "nguyen van 4321"]), [[1, "등사복)홍길동 1234 고졸"], [4, "이예시"]]);
  assert.deepEqual(offered(["등사복)박하나 5189 고졸 홍길동 1234"]), []);
  assert.deepEqual(offered(["홍길동 1234", "등)홍길동 1234"]), []); // two friends: a person decides
  assert.deepEqual(offered(["홍길동"], []), [[1, "홍길동"]]); // an office without payers: as before
  assert.deepEqual(offered(["김민준"]), []); // two payers have this name: it may be the one not in a class now
  assert.deepEqual(offered(["홍길동 1234"], [{ id: 9, name: "홍길동", last4: "1234" }, ...payers]), [[1, "홍길동 1234"]]); // one person with two SD accounts
  const twins = [{ id: 1, name: "홍길동", kakaoName: null }, { id: 9, name: "홍길동", kakaoName: null }];
  assert.deepEqual(friendsOfStudents(twins, ["홍길동 1234"], [{ id: 9, name: "홍길동", last4: "1234" }, ...payers]), []);
});

test("payers from the office; a broken or missing list does not break the students", () => {
  const body = { ok: true, api: 1, now: "2026-12-17T01:00:00.000Z", syncedAt: "2026-12-17T00:55:00.000Z", manager: { id: 7, name: "담당" }, semesters: [], weeks: [], courses: [], attended: [] };
  assert.equal(parseSnapshot(body)!.payers, null);
  assert.deepEqual(parseSnapshot({ ...body, payers: [[1, " 홍길동 ", "1234"], [2, "김민준", ""]] })!.payers, [{ id: 1, name: "홍길동", last4: "1234" }, { id: 2, name: "김민준", last4: "" }]);
  assert.equal(parseSnapshot({ ...body, payers: [[1]] })!.payers, null);
  assert.equal(parseSnapshot({ ...body, payers: "x" })!.payers, null);
});

test("what a friend is called in a text", () => {
  for (const [kakaoName, name] of [
    ["등사복)홍길동 1234 고졸 당근", "홍길동"],
    ["[사복] 홍길동1234", "홍길동"],
    ["ㄱ홍길동 팀장님", "홍길동 팀장"],
    ["ㅎ 홍길동", "홍길동"],
    ["홍길동(친구)", "홍길동"],
    ["홍길동 어머니 1234", "홍길동 어머니"],
    ["홍길동님", "홍길동"],
    ["홍길동", "홍길동"],
    ["Kim Lee", "Kim Lee"],
    ["♥엄마♥", "엄마"],
    ["1234", "1234"],
    ["ㅋㅋ", "ㅋㅋ"],
    ["님", "님"],
    ["홍길동씨", "홍길동"],
    ["홍길동 씨", "홍길동"],
    ["홍길동씨님", "홍길동"],
    ["사복)홍길동씨 고졸", "홍길동 고졸"],
    ["홍길동씨 어머니", "홍길동 어머니"],
    ["홍길동 어머님", "홍길동 어머"],
    ["아저씨", "아저씨"],
    ["홍길동 씨앗", "홍길동 씨앗"],
    ["당근 홍길동 5678 고졸 사복", "홍길동"],
    ["당근홍길동 5678", "홍길동"],
    ["당근 등사복)홍길동 1234", "홍길동"],
    ["당근 홍길동 어머니 5678", "홍길동 어머니"],
    ["당근마켓 1234", "당근마켓"],
    ["인스타그램 1234", "인스타그램"],
    ["카카오뱅크 1234", "카카오뱅크"],
    ["토스 고객센터", "토스 고객센터"],
    ["당근", "당근"],
    ["당근 1234", "당근"],
    ["카카오톡", "카카오톡"],
    ["카카오뱅크", "카카오뱅크"],
  ]) assert.equal(callName(kakaoName), name, kakaoName);
  for (const name of ["홍길동", "홍길동 어머니", "홍길동 팀장", "홍길동 어머", "남궁길동"]) assert.equal(oddName(name), false, name);
  for (const name of ["김씨", "홍길동 고졸", "홍길동 고졸 당근", "Kim Lee", "1234", "홍"]) assert.equal(oddName(name), true, name);
});

test("a student without a KakaoTalk name is looked up by name, like KakaoNames.Called in the PC program", () => {
  for (const friend of ["홍길동", "등사복)홍길동 1234 고졸", "[사복] 홍길동", "홍길동 1234 (소개)김철수", "홍길동1234", "2026 홍길동", "등사복) 홍길동", "홍길동".normalize("NFD"), "홍길동 1234 대형면허", "홍길동 1234 올케어반", "홍길동 1234, 고졸"]) assert.equal(isCalled(friend, "홍길동"), true, friend);
  for (const friend of ["홍길동 어머니", "등사복)홍길동 어머니 1234", "김철수 5555 (소개)홍길동", "홍길동이", "남홍길동", "김철수 홍길동", "홍길순", "", "홍길동(어머니)", "홍길동 (엄마) 1234", "홍길동 1234 어머니", "홍길동-어머니", "[엄마]홍길동", "홍길동 와이프", "홍길동 1234 배우자", "홍길동 할머니", "홍길동, 김철수", "홍길동 1234 형", "홍길동 모친", "홍길동 1234 부친", "홍길동 신랑", "홍길동 1234 여동생", "홍길동 1234 큰딸", "홍길동 1234 친형"]) assert.equal(isCalled(friend, "홍길동"), false, friend);
  assert.equal(isCalled("아무나", ""), false);
});

test("a student is not looked up by name when the friend may be somebody else", () => {
  const [a, b] = [{ id: 1, name: "홍길동" }, { id: 7, name: "홍길동" }];
  const lee = { id: 2, name: "이예시" };
  const paid = [{ id: 1, name: "홍길동", last4: "1234" }, { id: 2, name: "이예시", last4: "2222" }];
  assert.equal(nameDoubts([a, lee], new Map(), ["홍길동 1234"], paid)(a), null);
  assert.equal(nameDoubts([a, lee], new Map(), [], paid)(a), null);
  assert.match(nameDoubts([a, b, lee], new Map(), ["홍길동 5678"], paid)(a)!, /또 있어/); // the other one need not be picked
  assert.match(nameDoubts([a], new Map(), [], [...paid, { id: 9, name: "홍길동", last4: "" }])(a)!, /또 있어/);
  assert.match(nameDoubts([a, lee], new Map([[2, "등사복)홍길동 1234"]]), [], paid)(a)!, /연결되어/);
  assert.match(nameDoubts([a, lee], new Map(), ["등사복)홍길동 5678"], paid)(a)!, /뒷자리/);
  assert.equal(nameDoubts([a, lee], new Map([[2, "이예시 2222"]]), ["홍길동 어머니 5678"], paid)(a), null);
});
