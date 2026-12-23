import assert from "node:assert/strict";
import { test } from "node:test";
import { attachmentsProblem, MAX_TOTAL_BYTES } from "../lib/attachments.ts";
import { fillByHand } from "../lib/auto/rules.ts";
import { MAX_MESSAGES, MESSAGE_BREAK, messagesProblem, parseNames, splitMessages } from "../lib/message.ts";

test("several messages are one text with breaks", () => {
  assert.deepEqual(splitMessages(["안녕하세요", " ", "둘째 줄\n이어서 ", ""].join(MESSAGE_BREAK)), ["안녕하세요", "둘째 줄\n이어서"]);
  assert.deepEqual(splitMessages("하나만"), ["하나만"]);
  assert.deepEqual(splitMessages(" \n"), []);
  assert.equal(messagesProblem(Array(MAX_MESSAGES).fill("가")), null);
  assert.match(messagesProblem(Array(MAX_MESSAGES + 1).fill("가"))!, /20개/);
  assert.match(messagesProblem(["가".repeat(3001)])!, /3000자/);
});

test("a token without a value never stands in the way", () => {
  const values = { "{이름}": "홍길동", "{과목}": "" };
  assert.deepEqual(fillByHand("{이름}님 {과목} {아무거나}", values, {}), { text: "홍길동님 {과목} {아무거나}", open: ["{과목}", "{아무거나}"], left: ["{과목}", "{아무거나}"] });
  assert.deepEqual(fillByHand("{이름}님 {과목}", values, { "{과목}": "상담심리" }), { text: "홍길동님 상담심리", open: ["{과목}"], left: [] });
  assert.equal(fillByHand("{constructor}", {}, {}).text, "{constructor}");
});

test("any number of files, up to what they are together", () => {
  const files = (count: number, size: number) => Array.from({ length: count }, (_, i) => ({ name: `${i}.pdf`, type: "application/pdf", size }));
  assert.equal(attachmentsProblem(files(40, 1024 * 1024)), null);
  assert.match(attachmentsProblem(files(3, MAX_TOTAL_BYTES / 2.5))!, /100MB/);
});

test("names pasted from a spreadsheet are its first column", () => {
  assert.deepEqual(parseNames("이름\t번호\n홍길동1234\t010\n김철수, 이영희\n"), ["홍길동1234", "김철수", "이영희"]);
});
