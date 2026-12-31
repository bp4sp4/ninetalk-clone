import assert from "node:assert/strict";
import { test } from "node:test";
import { absentOf, fillVia, isSame, matchLeads, parseLeads, quickChecks, searchTexts, viaOf, type Lead } from "../lib/leads.ts";

let id = 0;
const lead = (name: string, last4 = "", rowIds = [`h${++id}`], mid4 = ""): Lead => ({ name, last4, mid4, agreed: true, rows: rowIds.map((row) => ({ id: row, kind: "hakjeom", status: "상담대기", next: null })) });
const states = (leads: Lead[], friends: string[], links = new Map<string, string>()) => matchLeads(leads, friends, links);

test("name and number the same: sure, but only when nobody else fits", () => {
  assert.deepEqual(states([lead("홍길동", "1234")], ["등사복)홍길동 1234 고졸", "김철수 5555"]), [{ state: "sure", kakaoName: "등사복)홍길동 1234 고졸" }]);
  // Two friends, two people, or a friend's name that is there twice.
  assert.equal(states([lead("홍길동", "1234")], ["홍길동 1234", "홍길동1234"])[0].state, "maybe");
  assert.deepEqual(states([lead("홍길동", "1234"), lead("홍길동", "1234")], ["홍길동 1234"]).map((match) => match.state), ["maybe", "maybe"]);
  assert.equal(states([lead("홍길동", "1234")], ["홍길동 1234", "홍길동 1234"])[0].state, "maybe");
});

test("anything less is only offered, with the reason", () => {
  const [match] = states([lead("홍길동", "1234")], ["홍길동 9999", "홍길동 어머니 1234", "홍길동", "김철수", "홍길똥 1234"]);
  assert.deepEqual(match, {
    state: "maybe",
    lost: null,
    candidates: [
      { kakaoName: "홍길똥 1234", alike: "near" },
      { kakaoName: "홍길동", alike: "name" },
      { kakaoName: "홍길동 9999", alike: "number" },
      { kakaoName: "홍길동 어머니 1234", alike: "family" },
    ],
  });
  assert.deepEqual(states([lead("홍길동", "1234")], ["김철수 5555"]), [{ state: "none" }]);
});

test("a link is kept by any row of the person, and its friend is nobody else's any more", () => {
  const links = new Map([["h900", "길동이"]]);
  assert.deepEqual(states([lead("홍길동", "1234", ["c1", "h900"]), lead("길동이")], ["길동이"], links), [{ state: "linked", kakaoName: "길동이" }, { state: "none" }]);
});

test("a linked friend who is gone from KakaoTalk has to be looked at again", () => {
  const links = new Map([["h901", "길동이"]]);
  assert.deepEqual(states([lead("홍길동", "1234", ["h901"])], ["홍길동 1234"], links), [{ state: "maybe", lost: "길동이", candidates: [{ kakaoName: "홍길동 1234", alike: "same" }] }]);
});

test("it has to be looked at again also when nobody is like them", () => {
  assert.deepEqual(states([lead("홍길동", "1234", ["h902"])], ["김철수"], new Map([["h902", "길동이"]])), [{ state: "maybe", lost: "길동이", candidates: [] }]);
});

test("rows linked to different friends, or one friend for two people, count as not linked", () => {
  assert.equal(states([lead("홍길동", "", ["h1a", "h1b"])], ["가", "나"], new Map([["h1a", "가"], ["h1b", "나"]]))[0].state, "none");
  assert.deepEqual(states([lead("홍길동", "", ["h2a"]), lead("김철수", "", ["h2b"])], ["가"], new Map([["h2a", "가"], ["h2b", "가"]])).map((match) => match.state), ["none", "none"]);
});

test("two who have the same friend can be told apart again", () => {
  // The office changed the number of one row: one person became two.
  const links = new Map([["h3a", "홍길동 1234"], ["h3b", "홍길동 1234"]]);
  assert.deepEqual(states([lead("홍길동", "1234", ["h3a"]), lead("홍길동", "9999", ["h3b"])], ["홍길동 1234"], links), [
    { state: "sure", kakaoName: "홍길동 1234" },
    { state: "maybe", lost: null, candidates: [{ kakaoName: "홍길동 1234", alike: "number" }] },
  ]);
});

test("a friend who was gone and is back has to be looked at again, unless name and number say who it is", () => {
  assert.deepEqual(matchLeads([lead("홍길동", "1234", ["h4"])], ["길동이"], new Map([["h4", "길동이"]]), new Set(["길동이"])), [{ state: "maybe", lost: "길동이", candidates: [] }]);
  assert.deepEqual(matchLeads([lead("홍길동", "1234", ["h4"])], ["홍길동 1234"], new Map([["h4", "홍길동 1234"]]), new Set(["홍길동 1234"])), [{ state: "sure", kakaoName: "홍길동 1234" }]);
  // Staff only wrote the KakaoTalk name anew.
  assert.deepEqual(states([lead("홍길동", "1234", ["h4"], "5678")], ["등)홍길동5678/당근/대졸"], new Map([["h4", "홍길동5678/당근"]])), [{ state: "sure", kakaoName: "등)홍길동5678/당근/대졸" }]);
});

test("the middle number says who it is as well as the last one", () => {
  const who = (friend: string, mid4 = "5678") => states([lead("홍길동", "1234", undefined, mid4)], [friend])[0].state;
  for (const friend of ["홍길동5678/당근/사복.심리/대졸", "등)홍길동5678/당근", "홍길동 1234", "홍길동 010-5678-1234", "홍길동 5678-1234", "홍길동 56781234", "5678 홍길동"]) assert.equal(who(friend), "sure", friend);
  // Somebody else of that name: not even offered, there would be hundreds.
  for (const friend of ["홍길동9999/당근/고졸", "홍길동 010-9999-1234", "홍길동 010-1111-5678", "홍길동 5555-9999"]) assert.equal(who(friend), "none", friend);
  // 010-1234-9999 is somebody else, "1234 2026" may be a year: never by itself.
  for (const friend of ["홍길동 1234-9999", "홍길동 1234 9999", "홍길동12349999", "홍길동 5678 2026"]) assert.equal(who(friend), "maybe", friend);
  assert.equal(who("홍길동9999/당근/고졸", ""), "maybe");
  for (const friend of ["홍길동5678 어머니", "김철수1111 (소개)홍길동5678", "홍길동/당근"]) assert.equal(who(friend), "maybe", friend);
  // One has it in the middle, the other at the end.
  assert.deepEqual(states([lead("홍길동", "1234", undefined, "5678"), lead("홍길동", "5678", undefined, "1111")], ["홍길동5678"]).map((match) => match.state), ["maybe", "maybe"]);
});

test("a tie that staff took back is not made again", () => {
  assert.deepEqual(matchLeads([lead("홍길동", "1234", ["h7"])], ["홍길동 1234"], new Map(), new Set(), new Set(["h7 홍길동 1234"])), [{ state: "none" }]);
});

test("friends are looked up the way staff write their names", () => {
  const leads = [lead("홍길동", "1234", undefined, "5678"), lead("김철수", "1111", undefined, "2222"), lead("이영희", "3333")];
  assert.deepEqual(leads.map(searchTexts(leads, [])), [["홍길동5678", "홍길동1234", "홍길동 5678", "홍길동 1234"], ["김철수2222", "김철수1111", "김철수 2222", "김철수 1111"], ["이영희3333", "이영희 3333"]]);
  assert.deepEqual(searchTexts(leads, ["홍길동 1234 고졸"])(leads[1])[0], "김철수 1111");
  assert.deepEqual(searchTexts(leads, ["등)홍길동5678/당근"])(leads[1])[0], "김철수2222");
});

test("a second friend of the linked name: it has to be looked at again", () => {
  assert.deepEqual(states([lead("홍길동", "1234", ["h5"])], ["길동이", "길동이"], new Map([["h5", "길동이"]])), [{ state: "maybe", lost: "길동이", candidates: [] }]);
});

test("looked over at once: ticked together only when nobody else could be meant", () => {
  const quick = (leads: Lead[], friends: string[], links = new Map<string, string>()) => quickChecks(leads, states(leads, friends, links), friends).map(({ index, kind, candidates }) => `${index} ${kind} ${candidates.map((one) => one.kakaoName).join(", ")}`);
  assert.deepEqual(quick([lead("홍길동", "1234"), lead("김철수", "5555"), lead("이영희", "7777"), lead("박민수", "1111")], ["홍길동 1234", "김철수 고졸", "이영회 7777", "박민수 2222"]), ["1 name 김철수 고졸", "2 near 이영회 7777", "3 pick 박민수 2222"]);
  // Two people of that name, or two friends: a person chooses.
  assert.deepEqual(quick([lead("김철수", "5555"), lead("김철수", "6666")], ["김철수"]), ["0 pick 김철수", "1 pick 김철수"]);
  assert.deepEqual(quick([lead("김철수", "5555")], ["김철수 고졸", "김철수 당근"]), ["0 pick 김철수 고졸, 김철수 당근"]);
  // One of them is there twice: not offered, but the other one is not the only one either.
  assert.deepEqual(quick([lead("김철수", "5555")], ["김철수 고졸", "김철수", "김철수"]), ["0 pick 김철수 고졸"]);
  assert.deepEqual(quick([lead("김철수", "5555")], ["김철수", "김철수"]), []);
  // Who introduced this friend, or somebody of the family, has the number: never ticked with the others.
  for (const friend of ["김철수 5555 (소개)홍길동 1234", "김철수 5555 홍길동 1234", "김철수(홍길동 1234 소개)", "김철수 (소개)홍길둥 1234", "홍길둥 1234 어머니"]) assert.deepEqual(quick([lead("홍길동", "1234")], [friend]), [`0 pick ${friend}`]);
  assert.deepEqual(quick([lead("홍길동", "1234")], ["등사복)홍길둥 1234 고졸"]), ["0 near 등사복)홍길둥 1234 고졸"]);
  for (const friend of ["홍길둥 1234 5678", "홍길둥 1234 (소개)김철수 1111"]) assert.deepEqual(quick([lead("홍길동", "1234")], [friend]), [`0 pick ${friend}`]);
  // Some other number anywhere in the name, or a number the office does not have.
  for (const friend of ["김철수 고졸 5555", "5555 김철수", "김철수 010-1234-5555", "김철수 ５５５５", "김철수 55555"]) assert.deepEqual(quick([lead("김철수", "6666")], [friend]), [`0 pick ${friend}`]);
  assert.deepEqual(quick([lead("김철수")], ["김철수 5555"]), ["0 pick 김철수 5555"]);
  // The friend is surely somebody else, or was linked to another friend before.
  assert.deepEqual(quick([lead("홍길동", "1234"), lead("홍길동")], ["홍길동 1234"]), []);
  assert.deepEqual(quick([lead("김철수", "5555", ["h6"])], ["김철수"], new Map([["h6", "철수"]])), ["0 pick 김철수"]);
});

test("half an answer is refused", () => {
  const person = { name: "홍길동", last4: "1234", agreed: false, rows: [{ id: "h1", kind: "hakjeom", status: "", next: "2026-12-22" }] };
  const body = { ok: true, api: 1, user: { id: 3, name: "담당" }, people: [person] };
  assert.equal(parseLeads(body)?.people[0].rows[0].status, "상태 없음");
  assert.equal(parseLeads({ ...body, people: [person, { name: "김철수" }] }), null);
  assert.equal(parseLeads({ ...body, people: [{ ...person, rows: [{ ...person.rows[0], kind: "other" }] }] }), null);
  assert.equal(parseLeads({ ...body, people: undefined }), null);
});

test("부재중: the latest round of a person, and nothing from an office that does not tell", () => {
  const row = (rowId: string, absent?: unknown) => ({ id: rowId, kind: "hakjeom", status: "상담대기", next: null, absent });
  const read = (...rows: unknown[]) => absentOf(parseLeads({ ok: true, api: 1, user: { id: 1, name: "담당" }, people: [{ name: "홍길동", rows }] })!.people[0]);
  assert.deepEqual(read(row("h1", { round: 1, on: "2026-12-30" }), row("h2", { round: 2, on: "2027-01-02" })), { round: 2, on: "2027-01-02" });
  assert.equal(read(row("h1")), null);
  assert.equal(read(row("h1", { round: 4, on: "2026-12-30" })), null);
  assert.equal(read(row("h1", { round: 1, on: "어제" })), null);
});

test("{대분류 통해서}: where they came from, or nothing at all", () => {
  const text = "안녕하세요!\n{대분류 통해서} 문의 주신 담당자입니다.";
  assert.equal(fillVia(text, "당근"), "안녕하세요!\n당근 통해서 문의 주신 담당자입니다.");
  assert.equal(fillVia(text, null), "안녕하세요!\n문의 주신 담당자입니다.");
  assert.equal(fillVia("{대분류 통해서}", "$&"), "$& 통해서");
  const row = (rowId: string, more = {}) => ({ id: rowId, kind: "hakjeom", status: "상담대기", next: null, ...more });
  const read = (...rows: unknown[]) => viaOf(parseLeads({ ok: true, api: 1, user: { id: 1, name: "담당" }, people: [{ name: "홍길동", rows }] })!.people[0]);
  assert.equal(read(row("h1", { via: "당근" }), row("h2", { via: "네이버" })), "당근");
  // The one that could not be reached is what the text is about.
  assert.equal(read(row("h1", { via: "당근" }), row("h2", { via: "네이버", absent: { round: 1, on: "2026-12-30" } })), "네이버");
  assert.equal(read(row("h1"), row("h2", { via: "네이버" })), null);
});

test("where somebody came from may stand before the name without a bracket", () => {
  const hong = lead("홍길동", "1234", undefined, "5678");
  for (const friend of ["당근 홍길동 5678 고졸 사복", "구글 고졸 홍길동 1234", "당근/홍길동/5678", "당근홍길동 5678", "당근 등사복)홍길동 5678", "당근 홍길동 5678".normalize("NFD")]) assert.equal(isSame(hong, friend), true, friend);
  for (const friend of ["김철수 홍길동 5678", "당근 김철수 홍길동 5678", "당근 홍길동 어머니 5678", "당근 홍길동 9999", "당근 홍길동", "김철수 당근 홍길동 5678", "당근 남홍길동 5678", "당근남홍길동 5678"]) assert.equal(isSame(hong, friend), false, friend);
  assert.deepEqual(states([hong], ["당근 홍길동 5678 고졸 사복"]), [{ state: "sure", kakaoName: "당근 홍길동 5678 고졸 사복" }]);
  assert.equal(searchTexts([hong], ["당근 홍길동 5678 고졸"])(hong)[0], "홍길동 5678");
});
