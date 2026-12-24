import assert from "node:assert/strict";
import { test } from "node:test";
import type { Course } from "../lib/sd/types.ts";
import { meets, type Condition } from "../lib/student-filter.ts";

const course = (progress: number | null, midTaken: boolean, finalTaken: boolean) => ({ progress, midTaken, finalTaken }) as Course;

test("several conditions: any of one field, all of the fields", () => {
  const late = course(30, false, true);
  const middle = course(60, true, false);
  const done = course(100, true, true);
  const fits = (...chosen: Condition[]) => [late, middle, done].map((item) => meets(item, chosen));
  assert.deepEqual(fits(), [true, true, true]);
  assert.deepEqual(fits("under50"), [true, false, false]);
  assert.deepEqual(fits("under50", "under80"), [true, true, false]);
  assert.deepEqual(fits("mid", "final"), [true, true, false]);
  assert.deepEqual(fits("under50", "final"), [false, false, false]);
  assert.deepEqual(fits("under80", "final"), [false, true, false]);
  assert.equal(meets(course(null, false, false), ["under50"]), false); // no progress is not little progress
});
