import assert from "node:assert/strict";
import { test } from "node:test";
import { isWhole, judge, newNames, newOnes, plain } from "../lib/auto/new-friends.ts";

const nobody = () => false;
const many = (count: number, word: string) => Array.from({ length: count }, (_, i) => ({ name: `${word}${i}` }));
const names = (friends: { name: string }[]) => friends.map((friend) => friend.name);
const there = many(20, "친구");

test("only names never seen before are new", () => {
  assert.deepEqual(judge([...there, { name: "김철수" }], names(there), 1, nobody), { fresh: ["김철수"], doubtful: [], tooMany: false });
});

test("somebody who changed their name is not a new friend", () => {
  // KakaoTalk has as many friends as before.
  assert.deepEqual(judge([...there.slice(1), { name: "지훈맘2027" }], names(there), 0, nobody), { fresh: [], doubtful: ["지훈맘2027"], tooMany: false });
  // One came and one changed the name: nobody can say which is which.
  assert.deepEqual(judge([...there.slice(1), { name: "지훈맘2027" }, { name: "김철수" }], names(there), 1, nobody).fresh, []);
});

test("a new friend who was not read does not make a changed name a new one", () => {
  // The number went up by one, for somebody whose name was not read or is there already.
  assert.deepEqual(judge([...there.slice(1), { name: "지훈맘2027" }], names(there), 1, nobody, names(there)), { fresh: [], doubtful: ["지훈맘2027"], tooMany: false });
  // Everybody of last time is there, whatever the spaces.
  assert.deepEqual(judge([...there.slice(1), { name: "친 구0" }, { name: "김철수" }], names(there), 1, nobody, names(there)).fresh, ["김철수"]);
});

test("another space in a name is not another name", () => {
  assert.deepEqual(judge([{ name: "김철수 1234" }], ["김철수1234"], 1, nobody), { fresh: [], doubtful: [], tooMany: false });
});

test("misread, twice there or maybe a student: not added, but told", () => {
  const read = [...there, { name: "홍길동", ocr_uncertain: true }, { name: "쌍둥이" }, { name: "쌍둥이" }, { name: "박학생" }, { name: "이영희" }];
  assert.deepEqual(judge(read, names(there), 5, (name) => name === "박학생"), { fresh: ["이영희"], doubtful: ["홍길동", "쌍둥이", "박학생"], tooMany: false });
});

test("a known name is left alone however it was read", () => {
  assert.deepEqual(judge([{ name: "홍길동", ocr_uncertain: true }, { name: "홍길동" }], ["홍길동"], 1, nobody).doubtful, []);
});

test("another KakaoTalk account is not a lot of new friends", () => {
  const known = names(many(400, "친구"));
  assert.equal(judge([...many(400, "친구"), ...many(30, "새")], known, 30, nobody).tooMany, false);
  assert.equal(judge([...many(400, "친구"), ...many(31, "새")], known, 31, nobody).tooMany, true);
  assert.equal(judge(many(12, "새"), known, 0, nobody).tooMany, true);
  assert.equal(judge(many(3, "새"), [], 3, nobody).tooMany, false);
});

test("only a whole list is remembered", () => {
  assert.equal(isWhole(428, 0, 428), true);
  assert.equal(isWhole(400, 20, 428), true);
  assert.equal(isWhole(181, 0, 200), false);
  assert.equal(isWhole(0, 0, 0), false);
});

test("new names on the way through the list, each once", () => {
  const before = new Set(["홍길동 1234", "김철수"].map(plain));
  assert.deepEqual(newNames([{ name: "홍길동1234" }, { name: "이영희" }, { name: " " }, { name: "김철수" }, { name: "이영희", ocr_uncertain: true }, { name: "박민수" }], before), [
    { name: "이영희", uncertain: true },
    { name: "박민수", uncertain: false },
  ]);
});

test("reading from the bottom ends when as many new names are there as the number of friends went up by", () => {
  const list = (...names: string[]) => names.map((name) => ({ name }));
  const before = new Set(["한평생", "홍길동", "김하나", "정다운"]);
  const none = new Set<string>();
  assert.equal(newOnes(list("한평생", "홍길동"), before, none, 1), null);
  assert.deepEqual(newOnes(list("한평생", "정새롬", "정다운"), before, none, 1), ["정새롬"]);
  assert.equal(newOnes(list("한평생", "정새롬", "정다운"), before, none, 2), null);
  // One of the two is registered here already.
  assert.deepEqual(newOnes(list("한평생", "정새롬", "정다운"), before, new Set(["한평생"]), 2), ["정새롬"]);
  assert.equal(newOnes(list("한평생"), before, new Set(["한평생"]), 1), null);
  // Rows that may not be friends: nobody known followed yet, or more of them than new friends.
  assert.equal(newOnes(list("한평생", "정새롬"), before, none, 1), null);
  assert.equal(newOnes(list("한평생", "정새롬", "조은날", "정다운"), before, none, 1), null);
  // 홍길동 should have been among them: renamed, maybe. 김하나 is further up.
  assert.equal(newOnes(list("한평생", "정새롬", "정다운"), before, none, 1, ["홍길동"]), null);
  assert.deepEqual(newOnes(list("한평생", "정새롬", "정다운"), before, none, 1, ["김하나", "한평생"]), ["정새롬"]);
  // 김하나, not read yet, may be the one with the number now. 김하나0000 is somebody else as far as anybody knows.
  assert.equal(newOnes(list("한평생", "정하나1234", "정다운"), before, none, 1, ["김하나1234/고졸"]), null);
  assert.equal(newOnes(list("한평생", "등)김하나1234", "정다운"), before, none, 1, ["김하나"]), null);
  assert.equal(newOnes(list("한평생", "정 김하나 어머니", "정다운"), before, none, 1, ["김하나"]), null);
  // 정하준 comes after 정다운: gone.
  assert.equal(newOnes(list("한평생", "히하준", "정다운"), before, none, 1, ["정하준"]), null);
  assert.deepEqual(newOnes(list("한평생", "정새롬1234", "정다운"), before, none, 1, ["김하나0000"]), ["정새롬1234"]);
});
