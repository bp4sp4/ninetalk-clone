import assert from "node:assert/strict";
import { test } from "node:test";
import { matchLeads, parseLeads, type Lead } from "../lib/leads.ts";

let id = 0;
const lead = (name: string, last4 = "", rowIds = [`h${++id}`]): Lead => ({ name, last4, agreed: true, rows: rowIds.map((row) => ({ id: row, kind: "hakjeom", status: "상담대기", next: null })) });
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

test("a friend who was gone and is back has to be looked at again", () => {
  const links = new Map([["h4", "홍길동 1234"]]);
  assert.deepEqual(matchLeads([lead("홍길동", "1234", ["h4"])], ["홍길동 1234"], links, new Set(["홍길동 1234"])), [{ state: "maybe", lost: "홍길동 1234", candidates: [{ kakaoName: "홍길동 1234", alike: "same" }] }]);
});

test("a second friend of the linked name: it has to be looked at again", () => {
  assert.deepEqual(states([lead("홍길동", "1234", ["h5"])], ["길동이", "길동이"], new Map([["h5", "길동이"]])), [{ state: "maybe", lost: "길동이", candidates: [] }]);
});

test("half an answer is refused", () => {
  const person = { name: "홍길동", last4: "1234", agreed: false, rows: [{ id: "h1", kind: "hakjeom", status: "", next: "2026-12-22" }] };
  const body = { ok: true, api: 1, user: { id: 3, name: "담당" }, people: [person] };
  assert.equal(parseLeads(body)?.people[0].rows[0].status, "상태 없음");
  assert.equal(parseLeads({ ...body, people: [person, { name: "김철수" }] }), null);
  assert.equal(parseLeads({ ...body, people: [{ ...person, rows: [{ ...person.rows[0], kind: "other" }] }] }), null);
  assert.equal(parseLeads({ ...body, people: undefined }), null);
});
