import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, dayWordProblem, fillTemplate, manualMatches, TOKENS, tokenValues, unknownTokens } from "../lib/auto/rules.ts";
import { parseSnapshot } from "../lib/sd/types.ts";
import { FIRST_TEXT, groupsOn, personalPart, REASONS } from "../lib/today.ts";

const semester = { id: 1, name: "1차", start: "2026-12-24", end: "2027-04-07", midStart: "2027-02-11 18:00:00", midEnd: "2027-02-15 17:00:00", finalStart: "2027-04-01 18:00:00", finalEnd: "2027-04-05 00:00:00" };
const later = { ...semester, id: 2, name: "2차", start: "2027-01-07", end: "2027-04-21" };
const weeks = [semester, later].flatMap(({ id, start }) => Array.from({ length: 15 }, (_, i) => [id, i + 1, addDays(start, i * 7), addDays(start, i * 7 + 13), i === 7 || i === 14 ? 1 : 0]));
const course = (id: number, studentId: number, over: object = {}) => ({ id, studentId, loginId: `s${studentId}`, name: `학생${studentId}`, semester: 1, lecture: `과목${id}`, progress: 0, status: "004002", statusName: "학습중", mid: "074001", final: "074001", ...over });
const coursesOf = (courses: object[], attended: number[][] = []) =>
  parseSnapshot({ ok: true, api: 1, now: "2026-12-24T01:00:00.000Z", syncedAt: "2026-12-24T00:55:00.000Z", manager: { id: 7, name: "담당" }, semesters: [semester, later], weeks, courses, attended })!.courses;
const on = (courses: ReturnType<typeof coursesOf>, date: string, time = "10:00") => Object.fromEntries(groupsOn(courses, `${date} ${time}`).map((group) => [group.reason, group.students]));

test("class start: the nearest date only, until the day before", () => {
  const list = coursesOf([course(1, 1), course(2, 2, { semester: 2 })]);
  assert.deepEqual(on(list, "2026-12-09"), {}); // 15 days ahead
  assert.deepEqual(on(list, "2026-12-16"), { start: [{ id: 1, courses: { 1: "개강 예정" } }] });
  assert.equal(groupsOn(list, "2026-12-16 10:00")[0].title, "12월 24일(목)에 개강해요");
  assert.deepEqual(on(list, "2026-12-24").start, [{ id: 2, courses: { 2: "개강 예정" } }]);
});

test("0% counts from the seventh day, attendance on the day it closes", () => {
  const list = coursesOf([course(1, 1), course(2, 1, { progress: 6.7 }), course(3, 2, { status: "004005" })], [[2, 1]]);
  assert.equal(on(list, "2026-12-30").not_started, undefined);
  assert.deepEqual(on(list, "2026-12-31").not_started, [{ id: 1, courses: { 1: "12월 24일(목) 개강" } }]);
  assert.equal(on(list, "2027-01-05").due, undefined);
  assert.deepEqual(on(list, "2027-01-06").due, [{ id: 1, courses: { 1: "1주차 오늘 마감" } }]);
});

test("missed weeks: three closed ones of one course, exam weeks not counted", () => {
  const list = coursesOf([course(1, 1), course(2, 2)], [[2, 1]]);
  assert.equal(on(list, "2027-01-20").missed, undefined); // the third closes today
  assert.deepEqual(on(list, "2027-01-21").missed, [{ id: 1, courses: { 1: "지난 출석 3번 빠짐" } }]);
  const [first] = on(list, "2027-03-10").missed; // weeks 1 to 9 closed, 8 is the exam
  assert.equal(first.courses[1], "지난 출석 8번 빠짐");
  // Week 14 closes on 2027-04-07 and week 15 is the exam: nothing left to catch up after that.
  const ended = coursesOf([course(1, 1)]).map((item) => ({ ...item, semester: { ...item.semester, end: "2027-04-14" } }));
  assert.ok(on(ended, "2027-04-07").missed && on(ended, "2027-04-07").not_started);
  assert.deepEqual(on(ended, "2027-04-08"), {});
});

test("exams: only while they can be taken", () => {
  const list = coursesOf([course(1, 1), course(2, 2, { mid: "074003" })]);
  const exam = (date: string, time: string) => on(list, date, time).exam?.map(({ id }) => id);
  assert.equal(exam("2027-02-11", "17:59"), undefined);
  assert.deepEqual(exam("2027-02-11", "18:00"), [1]);
  assert.equal(exam("2027-02-15", "17:00"), undefined);
  assert.deepEqual(exam("2027-04-05", "23:00"), [1, 2]); // no closing time given: the whole last day
});

test("the first texts fill completely and raise no date question", () => {
  const list = coursesOf([course(1, 1)]);
  const when = { due: "2027-01-06", exam: "2027-02-13", not_started: "2026-12-31", missed: "2027-01-21", start: "2026-12-16" };
  for (const reason of REASONS) {
    assert.deepEqual(unknownTokens(FIRST_TEXT[reason], TOKENS), []);
    assert.ok(on(list, when[reason])[reason], reason);
    const matches = manualMatches(FIRST_TEXT[reason], list, when[reason]);
    const { text, missing } = fillTemplate(FIRST_TEXT[reason], tokenValues("김예시", matches));
    assert.deepEqual(missing, [], reason);
    assert.equal(dayWordProblem(FIRST_TEXT[reason], text, matches, when[reason]), null, reason);
  }
});

test("names and numbers typed by hand do not go to the AI", () => {
  const names = ["김예시", "이수", "kim01"];
  for (const [text, found] of [["김예시님 안녕하세요", "김예시"], ["이수님 안녕하세요", "이수"], ["이수 학생", "이수"], ["아이디 kim01", "kim01"], ["010-1234-5678로", "010-1234-5678"], ["01012345678", "01012345678"], ["예시님 안녕하세요", "김예시"], ["김 예시 학생", "김예시"], ["이수야", "이수"], ["KIM01", "kim01"], ["010 - 1234 - 5678", "010 - 1234 - 5678"], ["+82 10-1234-5678", "+82 10-1234-5678"], ["(02) 123-4567로", "02) 123-4567"], ["０１０１２３４５６７８", "01012345678"]]) assert.equal(personalPart(text, names), found, text);
  for (const text of ["{이름}님, 과목 이수에 문제가 없도록", "{담당자번호}로 연락 주세요", "1월 6일까지 1600-0400", "2027.01.06 ~ 2027.01.12", "예시를 보여 드리면", "{이름}님 {담당자}"]) assert.equal(personalPart(text, names), null, text);
});
