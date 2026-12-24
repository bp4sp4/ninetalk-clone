import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CHANGELOG, changesSince } from "../lib/changelog.ts";
import { compareVersions } from "../lib/update.ts";

test("every release says what changed", () => {
  const { version } = JSON.parse(readFileSync(new URL("../../desktop/package.json", import.meta.url), "utf8")) as { version: string };
  assert.ok(CHANGELOG.some((change) => change.version === version), `lib/changelog.ts has no entry for ${version}`);
  assert.ok(CHANGELOG.every((change) => change.points.length > 0 && /^\d{4}-\d{2}-\d{2}$/.test(change.date)));
  // Newest first, each once.
  assert.ok(CHANGELOG.every((change, index) => index === 0 || compareVersions(CHANGELOG[index - 1].version, change.version) > 0));
});

const all = ["0.1.11", "0.1.10", "0.1.9"].map((version) => ({ version, date: "2026-12-01", points: ["x"] }));
const since = (seen: string | null, current: string) => changesSince(seen, current, all).map((change) => change.version);

test("what is new: everything after the version used last, up to this one", () => {
  assert.deepEqual(since("0.1.9", "0.1.11"), ["0.1.11", "0.1.10"]);
  assert.deepEqual(since("0.1.9", "0.1.10"), ["0.1.10"]); // a later entry is not out yet
  assert.deepEqual(since("0.1.11", "0.1.11"), []);
  assert.deepEqual(since("0.1.11", "0.1.10"), []); // went back to an older one
  assert.deepEqual(since(null, "0.1.11"), ["0.1.11"]); // updated from a version that did not keep it
  assert.deepEqual(since("0.1.11", "0.1.12"), []); // nothing written for it
});
