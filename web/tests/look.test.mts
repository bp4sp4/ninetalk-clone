import assert from "node:assert/strict";
import { test } from "node:test";
import type { Lead } from "../lib/leads.ts";
import { foundNames, pickFound } from "../lib/look.ts";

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

test("what a search for people of the office found: nobody who came up is left out silently", () => {
  const hong: Lead = { name: "홍길동", last4: "1234", mid4: "5678", agreed: true, rows: [{ id: "h1", kind: "hakjeom", status: "상담대기", next: null }] };
  const pick = (names: (string | [string])[], known: string[] = [], probes: string[] | null = known) => pickFound(list(names), [hong], known, probes);
  assert.deepEqual(pick(["당근 홍길동 5678 고졸"]), { fresh: ["당근 홍길동 5678 고졸"], doubtful: [], others: [], unreadable: 0 });
  assert.deepEqual(pick(["김철수 홍길동 5678"]), { fresh: [], doubtful: [], others: ["김철수 홍길동 5678"], unreadable: 0 });
  assert.deepEqual(pick([["홍길동 5678"]]).doubtful, ["홍길동 5678"]);
  assert.deepEqual(pick(["홍길동 5678", "홍길동 5678"]).doubtful, ["홍길동 5678"]);
  // Registered friends were looked up first: they, and who came up with them, say nothing about these people.
  assert.deepEqual(pick(["이영희", "이영희 어머니", "홍길동 5678"], ["이영희"]), { fresh: ["홍길동 5678"], doubtful: [], others: [], unreadable: 0 });
  // The whole list was read: everybody else is just another friend.
  assert.deepEqual(pick(["김철수", "홍길동 5678"], [], null).others, []);
});
