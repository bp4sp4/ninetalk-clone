import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, blankLeft, careBroken, careOf, veteransOf, weekNotes, commonValues, dayWordProblem, examOver, fillTemplate, forStudent, manualMatches, RULE_INFO, RULE_KINDS, targetsOn, takenByOther, tokensFor, tokenValues, unknownTokens, weekday, withObject, type RuleKind } from "../lib/auto/rules.ts";
import { isSendTime, phaseOf, sendAtFor } from "../lib/auto/schedule.ts";
import { parseSnapshot, type Snapshot } from "../lib/sd/types.ts";

// 2026-12-24 is a Thursday: the class start in the plan.
const semester = { id: 1, name: "2026년도 2학기 9차", start: "2026-12-24", end: "2027-04-07", midStart: "2027-02-11 18:00:00", midEnd: "2027-02-15 17:00:00", finalStart: "2027-04-01 18:00:00", finalEnd: "2027-04-05 17:00:00" };
const weeks = Array.from({ length: 15 }, (_, i) => [1, i + 1, addDays("2026-12-24", i * 7), addDays("2026-12-24", i * 7 + 13), i === 7 || i === 14 ? 1 : 0]);
const course = (over: object = {}) => ({ id: 10, studentId: 5, loginId: "kim", name: "김예시", semester: 1, lecture: "사회복지학개론", progress: 32.46, status: "004002", statusName: "학습중", mid: "074001", final: "074001", ...over });
const raw = (courses: object[], attended: number[][] = []) => ({ ok: true, api: 1, now: "2026-12-24T01:00:00.000Z", syncedAt: "2026-12-24T00:55:00.000Z", manager: { id: 7, name: "담당" }, semesters: [semester], weeks, courses, attended });
const snap = (courses: object[], attended?: number[][]): Snapshot => {
  const parsed = parseSnapshot(raw(courses, attended));
  assert.ok(parsed);
  return parsed;
};
const days = (kind: RuleKind, s: Snapshot, admin: string[] = []) => {
  const hits: string[] = [];
  for (let d = "2026-12-01"; d < "2027-05-01"; d = addDays(d, 1)) if (targetsOn(kind, s.courses, d, admin).length) hits.push(d);
  return hits;
};

test("dates", () => {
  assert.equal(weekday("2026-12-24"), 4);
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});

test("each rule fires on exactly its days", () => {
  const s = snap([course()]);
  assert.deepEqual(days("start", s), ["2026-12-24"]);
  assert.deepEqual(days("end", s), ["2027-04-07"]);
  assert.deepEqual(days("exam_before", s), ["2027-02-10", "2027-03-31"]);
  assert.equal(weekday("2027-02-10"), 3); // Wednesday, as decided
  assert.deepEqual(days("exam_absent", s), ["2027-02-15", "2027-04-05"]);
  assert.deepEqual(days("admin", s, ["2026-12-23", "2027-01-15", "2027-04-07", "2027-04-08"]), ["2027-01-15", "2027-04-07"]);
  const attendance = days("attendance", s);
  assert.equal(attendance.length, 13); // 15 weeks minus the two exam weeks
  assert.equal(attendance[0], "2026-12-31");
});

test("people who did it are left out", () => {
  assert.deepEqual(days("exam_absent", snap([course({ mid: "074003", final: "074004" })])), []);
  assert.deepEqual(days("exam_before", snap([course({ mid: "074004" })])), ["2027-03-31"]);
  assert.equal(days("exam_absent", snap([course({ mid: "074002" })])).length, 2); // broken off = not taken
  assert.ok(!days("attendance", snap([course()], [[10, 1]])).includes("2026-12-31"));
  for (const status of ["004003", "004004", "004005"]) {
    // On the last day the course may already be closed (passed or failed); only a canceled one gets nothing.
    for (const kind of RULE_KINDS) assert.deepEqual(days(kind, snap([course({ status })]), ["2027-01-15"]), kind === "end" && status !== "004005" ? ["2027-04-07"] : [], `${kind} ${status}`);
  }
});

test("several courses become one message", () => {
  const s = snap([course(), course({ id: 11, lecture: "아동복지론", progress: 41 }), course({ id: 12, studentId: 6, name: "이예시" })], [[11, 1]]);
  assert.equal(targetsOn("start", s.courses, "2026-12-24").length, 2);
  const [target] = targetsOn("start", s.courses, "2026-12-24");
  assert.equal(target.keys.length, 1);
  const values = tokenValues(target.name, target.matches);
  assert.equal(values["{과목}"], "사회복지학개론, 아동복지론");
  assert.equal(values["{진도율}"], "사회복지학개론 32.5%, 아동복지론 41%");
  // Only the course that was not attended is named.
  const [late] = targetsOn("attendance", s.courses, "2026-12-31");
  assert.equal(tokenValues(late.name, late.matches)["{과목}"], "사회복지학개론");
  assert.equal(tokenValues(late.name, late.matches)["{주차}"], "1주차");
});

test("two semesters on one day are two messages, except for notices without a date", () => {
  const other = { ...semester, id: 2, name: "2026년도 2학기 10차" };
  const body = raw([course(), course({ id: 20, semester: 2, lecture: "아동복지론" })]);
  const s = parseSnapshot({ ...body, semesters: [semester, other], weeks: [...weeks, ...weeks.map(([, ...rest]) => [2, ...rest])] })!;
  const found = targetsOn("exam_before", s.courses, "2027-02-10");
  assert.deepEqual(found.map((target) => tokenValues(target.name, target.matches)["{과목}"]), ["사회복지학개론", "아동복지론"]);
  assert.equal(new Set(found.flatMap((target) => target.keys)).size, 2);
  assert.equal(targetsOn("start", s.courses, "2026-12-24").length, 1);
});

test("no attendance notice once the week has closed", () => {
  const s = parseSnapshot({ ...raw([course()]), weeks: [[1, 1, "2026-12-24", "2026-12-30", 0], [1, 2, "2026-12-31", "2027-01-13", 0]] })!;
  assert.deepEqual(days("attendance", s), ["2027-01-07"]);
});

test("진도 0% and 출석 미달 share the students of a day, with all their courses", () => {
  const all = snap([
    course({ progress: 0 }), // 5: nothing done
    course({ id: 20, studentId: 6, progress: 0 }), // 6: one course begun, the week not finished
    course({ id: 21, studentId: 6, progress: 5 }),
    course({ id: 30, studentId: 7, progress: 0 }), // 7: attended the week in the other one
    course({ id: 31, studentId: 7, progress: 6.7 }),
  ], [[31, 1]]).courses;
  const date = "2026-12-31";
  assert.deepEqual([...takenByOther("attendance", all, date)], ["5:1"]);
  assert.deepEqual([...takenByOther("not_started", all, date)], ["6:1", "7:1"]);
  // Any other week is 출석 미달's alone.
  assert.equal(takenByOther("attendance", all, "2027-01-07").size, 0);
});

test("nothing done a week after the start: one notice, with the key of that week's attendance notice", () => {
  const zero = snap([course({ progress: 0 }), course({ id: 11, lecture: "아동복지론", progress: 0 }), course({ id: 12, lecture: "심리학개론" })]);
  assert.deepEqual(days("not_started", zero), ["2026-12-31"]);
  const [target] = targetsOn("not_started", zero.courses, "2026-12-31");
  const values = tokenValues(target.name, target.matches);
  assert.equal(values["{과목}"], "사회복지학개론, 아동복지론");
  assert.equal(`${values["{주차}"]} ${values["{출석마감}"]}`, "1주차 1월 6일(수)");
  assert.deepEqual(target.keys, targetsOn("attendance", zero.courses, "2026-12-31")[0].keys);
  for (const progress of [6.7, null]) assert.deepEqual(days("not_started", snap([course({ progress })])), [], String(progress));
  assert.deepEqual(days("not_started", snap([course({ progress: 0, status: "004005" })])), []);
  assert.deepEqual(days("not_started", snap([course({ progress: 0 })], [[10, 1]])), []); // the two numbers disagree
});

const COMMON = commonValues({ name: "김담당", phone: "010-1234-5678" }, { date: "2027-01-15", from: "2027-01-04", to: "2027-01-29", docs: "2027-02-05" });

test("texts get the right dates", () => {
  const s = snap([course()]);
  const textFor = (kind: RuleKind, date: string, text: string) => {
    const [target] = targetsOn(kind, s.courses, date, ["2027-01-15"]);
    return fillTemplate(text, tokenValues(target.name, target.matches, COMMON)).text;
  };
  assert.equal(textFor("start", "2026-12-24", "{학습기간} / {중간고사기간} / {기말고사기간}"), "26.12.24(목) ~ 27.04.07(수) / 27.02.11(목) ~ 27.02.15(월) / 27.04.01(목) ~ 27.04.05(월)");
  assert.equal(
    textFor("admin", "2027-01-15", "{분기} {신청시작} {신청마감} {서류마감} {담당자} {담당자번호}"),
    "2027년 1분기 2027년 1월 4일(월) 2027년 1월 29일(금) 2027년 2월 5일(금) 김담당 010-1234-5678",
  );
  assert.equal(textFor("exam_before", "2027-02-10", "내일 {시험시작일} {시험}: {시험시작} ~ {시험마감}"), "내일 2월 11일(목) 중간고사: 2월 11일(목) 18:00 ~ 2월 15일(월) 17:00");
  assert.equal(textFor("exam_absent", "2027-04-05", "{시험} {과목} {시험마감일시}"), "기말고사 사회복지학개론 2027년 4월 5일(월) 17:00"); // the last day
  assert.equal(textFor("attendance", "2026-12-31", "{주차} {과목} {출석마감}"), "1주차 사회복지학개론 1월 6일(수)");
});

test("an exam without a closing time gets no text, and a closed one is over", () => {
  const match = { course: snap([course()]).courses[0], extra: { exam: "중간고사", examStart: "2027-02-11 00:00:00", examEnd: "2027-02-15 00:00:00" } };
  assert.deepEqual(fillTemplate("{시험시작} {시험마감} {시험마감일시}", tokenValues("김예시", [match])).missing, ["{시험마감}", "{시험마감일시}"]);
  assert.equal(examOver(match, "2027-02-15 18:00"), false);
  const timed = { ...match, extra: { ...match.extra, examEnd: "2027-02-15 17:00:00" } };
  assert.equal(examOver(timed, "2027-02-15 16:59"), false);
  assert.equal(examOver(timed, "2027-02-15 17:00"), true);
});

test("'today' and 'tomorrow' that do not fit the dates are noticed", () => {
  const s = snap([course()]);
  const check = (text: string, today: string) => dayWordProblem(text, text, manualMatches(text, s.courses, today), today);
  const before = "내일 {시험시작일}부터 {시험}";
  assert.equal(check(before, "2027-02-10"), null);
  assert.equal(check(before, "2027-02-11"), "내일 {시험시작일}부터");
  assert.equal(check(before, "2027-02-14"), "내일 {시험시작일}부터"); // the day before it closes
  const last = "{시험} 기간이 금일 종료되어";
  assert.equal(check(last, "2027-02-15"), null);
  for (const today of ["2027-02-05", "2027-02-11", "2027-02-12", "2027-02-16"]) assert.equal(check(last, today), "금일 종료", today);
  assert.equal(check("오늘부터 개강 {학습기간}", "2026-12-24"), null);
  assert.equal(check("오늘부터 개강 {학습기간}", "2026-12-25"), "오늘");
  assert.equal(check("{이름}님 오늘 하루도 힘내세요", "2026-12-25"), null);
});

test("only 올케어반 students get their part", () => {
  const draft = "a\n{올케어반 시작}\nb\n{올케어반 끝}\nc";
  assert.equal(forStudent(draft, false), "a\nc");
  assert.equal(forStudent(draft, true), "a\nb\nc");
  assert.equal(careBroken(draft), false);
  assert.deepEqual(unknownTokens(draft, tokensFor("start")), []);
  for (const text of ["{올케어반 시작} a", "a {올케어반 끝}", "{올케어반 끝} a {올케어반 시작}", "{올케어반 시작}{올케어반 시작} a {올케어반 끝}"]) assert.ok(careBroken(text), text);
});

test("the word after a notice's name", () => {
  assert.deepEqual(RULE_KINDS.map((kind) => withObject(RULE_INFO[kind].label).at(-1)), ["를", "를", "를", "를", "을", "을", "를"]);
});

test("places nobody filled in are found", () => {
  for (const text of ["oo월 oo일부터", "20oo년 1분기", "00월 00일(o)까지", "010-oooo-oooo", "○○님", "2o.oo.oo(o)", "ㅇㅇㅇ 팀장", "내일 0월 0일(목)", "ㅇ월 ㅇ일까지", "ㅇ주차"]) assert.ok(blankLeft(text), text);
  for (const text of ["www.google.com", "10:00부터 18:00까지", "1월 4일", "1600-0400", "book", "2026년 10월 30일", "100일", "2000년", "18:00일정", "1월 20일", "10월 30일", "10주차", "결석이 0일 때", "D-0일", "ㅇ일시 : 2월"]) assert.equal(blankLeft(text), null, text);
});

test("every draft fills completely", () => {
  const s = snap([course()]);
  const when: Record<RuleKind, string> = { start: "2026-12-24", not_started: "2026-12-31", exam_before: "2027-02-10", exam_absent: "2027-02-15", attendance: "2026-12-31", end: "2027-04-07", admin: "2027-01-15" };
  for (const kind of RULE_KINDS) {
    const { draft } = RULE_INFO[kind];
    assert.deepEqual(unknownTokens(draft, tokensFor(kind)), [], kind);
    const [target] = targetsOn(kind, (kind === "not_started" ? snap([course({ progress: 0 })]) : s).courses, when[kind], ["2027-01-15"]);
    const { text, missing } = fillTemplate(forStudent(draft, true), tokenValues(target.name, target.matches, COMMON));
    assert.deepEqual(missing, [], kind);
    assert.equal(blankLeft(text), null, kind);
    assert.ok(!/[{}]/.test(text), kind);
  }
});

test("templates", () => {
  assert.deepEqual(fillTemplate("{이름}님 {주차}", { "{이름}": "{주차}", "{주차}": "" }), { text: "{주차}님 ", missing: ["{주차}"] });
  assert.deepEqual(unknownTokens("{이름}{이름 }{시험}", tokensFor("start")), ["{이름 }", "{시험}"]);
});

test("a broken answer is refused, not half used", () => {
  assert.equal(parseSnapshot(null), null);
  assert.equal(parseSnapshot({ ok: false, error: "waiting" }), null);
  assert.equal(parseSnapshot({ ...raw([course()]), syncedAt: undefined }), null);
  assert.equal(parseSnapshot({ ...raw([course()]), manager: { name: "담당" } }), null);
  assert.equal(parseSnapshot({ ...raw([course()]), attended: undefined }), null);
  assert.equal(parseSnapshot(raw([course({ semester: 99 })])), null);
  assert.equal(parseSnapshot(raw([course({ mid: undefined })])), null);
  assert.equal(parseSnapshot({ ...raw([course()]), semesters: [{ ...semester, midStart: "2027-02-11T10:00:00" }] }), null);
  assert.equal(parseSnapshot(raw([course({ studentId: "5" })])), null);
  assert.equal(parseSnapshot({ ...raw([]), semesters: [{ ...semester, midStart: null, finalStart: "1900-01-01 00:00:00" }] })?.courses.length, 0);
});

test("schedule", () => {
  const at = (time: string) => new Date(`2027-02-15T${time}:00`);
  assert.equal(phaseOf(at("08:54"), "2027-02-15", "09:00"), "early");
  assert.equal(phaseOf(at("08:55"), "2027-02-15", "09:00"), "open");
  assert.equal(phaseOf(at("10:00"), "2027-02-15", "09:00"), "open");
  assert.equal(phaseOf(at("10:01"), "2027-02-15", "09:00"), "missed");
  assert.equal(sendAtFor(at("08:55"), "2027-02-15", "09:00").getTime(), at("09:00").getTime());
  assert.equal(sendAtFor(at("09:30"), "2027-02-15", "09:00").getTime(), at("09:35").getTime());
  assert.ok(isSendTime("09:00") && !isSendTime("07:59") && !isSendTime("21:00") && !isSendTime("9:00"));
});

test("a hand-written message names one exam or one week, and only its courses", () => {
  const s = snap([course({ mid: "074003" }), course({ id: 11, lecture: "아동복지론" }), course({ id: 12, lecture: "심리학개론" })], [[12, 1]]);
  const fill = (text: string, date: string) => fillTemplate(text, tokenValues("김예시", manualMatches(text, s.courses, date)));
  assert.equal(fill("{과목}", "2027-01-01").text, "사회복지학개론, 아동복지론, 심리학개론");
  assert.equal(fill("{시험}: {과목} {시험시작}", "2027-02-15").text, "중간고사: 아동복지론, 심리학개론 2월 11일(목) 18:00");
  assert.equal(fill("{시험}: {과목}", "2027-02-16").text, "기말고사: 사회복지학개론, 아동복지론, 심리학개론");
  assert.deepEqual(fill("{시험}", "2027-04-08").missing, ["{시험}"]);
  // Weeks 1 and 2 are both open on 12-31; week 1 closes first, and one course attended it.
  assert.equal(fill("{주차} {과목} {출석마감}", "2026-12-31").text, "1주차 사회복지학개론, 아동복지론 1월 6일(수)");
});

test("올케어반: everybody but 보훈대상자 from the SD site; marks by hand only where it says nothing", () => {
  const s = snap([course({ id: 10, studentId: 1, veteran: true }), course({ id: 11, studentId: 2, veteran: false }), course({ id: 12, studentId: 3 }), course({ id: 13, studentId: 4 }), course({ id: 14, studentId: 1, veteran: false })]);
  assert.deepEqual(s.courses.map((c) => c.veteran), [true, false, null, null, false]);
  assert.deepEqual([...veteransOf(s.courses)], [[1, true], [2, false]]); // one course saying 보훈 is enough
  // Marked by hand: 1 (보훈, so not), 3 (the SD site says nothing, so yes). 2 is not marked but in 올케어반.
  assert.deepEqual([...careOf(s.courses, new Set([1, 3]))].sort(), [2, 3]);
});

test("week notes: exam weeks and dates from the SD site, missed weeks opened so far", () => {
  const s = snap([course()], [[10, 1, 3]]);
  const notes = { midWeek: 8, midDates: "2/11~2/15", finalWeek: 15, finalDates: "4/1~4/5" };
  assert.deepEqual(weekNotes(s.courses[0], "2027-01-14"), { ...notes, missed: [2, 4] });
  assert.deepEqual(weekNotes(s.courses[0], "2026-12-24"), { ...notes, missed: [] });
  // Exam dates moved for a holiday: shown as the SD site has them now.
  const moved = parseSnapshot({ ...raw([course()]), semesters: [{ ...semester, midStart: "2027-02-18 18:00:00", midEnd: "2027-02-22 17:00:00", finalStart: null, finalEnd: null }] });
  assert.ok(moved);
  assert.deepEqual(weekNotes(moved.courses[0], "2027-01-01"), { midWeek: 8, midDates: "2/18~2/22", finalWeek: 15, finalDates: null, missed: [1, 2] });
});
