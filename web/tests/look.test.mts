import assert from "node:assert/strict";
import { test } from "node:test";
import { foundNames } from "../lib/look.ts";

const list = (names: (string | [string])[], more = {}) => ({ friend_list: names.map((one) => (typeof one === "string" ? { name: one } : { name: one[0], ocr_uncertain: true })), ...more });

test("a part of the name finds the friend, whatever the spaces", () => {
  assert.deepEqual(foundNames(list(["홍길동1234/당근", "김철수5678"]), "홍길동 1234", false).hits, [{ name: "홍길동1234/당근", count: 1, uncertain: false }]);
  assert.deepEqual(foundNames(list(["홍길동 1234"]), "길동1234", true).hits.length, 1);
});

test("friends of the very same name are counted together", () => {
  assert.deepEqual(foundNames(list(["홍길동", "홍길동", "홍길동2"]), "홍길동", false).hits.map(({ name, count }) => [name, count]), [["홍길동", 2], ["홍길동2", 1]]);
});

test("a name read wrong is shown with a doubt only when it came up in the search", () => {
  assert.deepEqual(foundNames(list([["홍길둥1234"]]), "홍길동", false).hits, [{ name: "홍길둥1234", count: 1, uncertain: true }]);
  assert.deepEqual(foundNames(list([["홍길둥1234"]]), "홍길동", true).hits, []);
  assert.equal(foundNames(list(["홍길동"], { ocr_precise: false }), "홍길동", false).hits[0].uncertain, true);
});
