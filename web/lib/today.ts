// Who needs a message today and why, from the student list alone. Pure: no clock, database, network or AI here.
import { addDays, isActive, koreanDate } from "./auto/rules.ts";
import type { Course } from "./sd/types";

/** Most urgent first. The office writes texts for these (src/lib/hanpyeongtok/draft.ts there). */
export const REASONS = ["due", "exam", "not_started", "missed", "start"] as const;
export type Reason = (typeof REASONS)[number];
export const isReason = (value: unknown): value is Reason => REASONS.includes(value as Reason);

/** This many closed weeks of one course without attendance. */
const MISSED_WEEKS = 3;
/** Class starts this many days ahead are listed. */
const START_DAYS = 14;

/** courses: course id -> what it is about, shown next to the course. */
export type Group = { reason: Reason; title: string; hint: string; students: { id: number; courses: Record<number, string> }[] };

/** The plain text a group starts with; works without AI. No "오늘" or "내일": those are checked against the dates when sent. */
export const FIRST_TEXT: Record<Reason, string> = {
  due: "{이름}님, 안녕하세요. 한평생교육원입니다.\n{과목} {주차} 출석 인정이 {출석마감}에 마감됩니다.\n마감 전에 꼭 들어 주세요.",
  exam: "{이름}님, 안녕하세요. 한평생교육원입니다.\n{과목} {시험} 응시 기록이 아직 없습니다.\n{시험마감}까지 꼭 응시해 주세요.",
  not_started: "{이름}님, 안녕하세요. 한평생교육원입니다.\n{개강일}에 개강한 {과목} 강의를 아직 시작하지 않으셨습니다.\n지금부터 하나씩 들어 주세요.",
  missed: "{이름}님, 안녕하세요. 한평생교육원입니다.\n{과목} 출석이 여러 주 비어 있어 연락드립니다.\n수강에 어려운 점이 있으시면 편하게 말씀해 주세요.",
  start: "{이름}님, 안녕하세요. 한평생교육원입니다.\n{개강일}에 {과목} 수업이 시작됩니다.\n학습 기간은 {학습기간}입니다.",
};

/** now: "YYYY-MM-DD HH:MM" in Korean time. Groups without students are left out; a student can be in several. */
export function groupsOn(courses: readonly Course[], now: string): Group[] {
  const today = now.slice(0, 10);
  const active = courses.filter(isActive);
  const running = active.filter(({ semester }) => semester.start <= today && today <= semester.end);

  /** Something is left to attend: near the end, asking for it would be too late. */
  const canAttend = ({ weeks }: Course) => weeks.some((week) => !week.exam && !week.attended && week.end >= today);
  const openExam = (course: Course) =>
    [
      { exam: "중간고사", taken: course.midTaken, start: course.semester.midStart, end: course.semester.midEnd },
      { exam: "기말고사", taken: course.finalTaken, start: course.semester.finalStart, end: course.semester.finalEnd },
    ].find(({ taken, start, end }) => {
      if (taken || !start || !end || start.slice(0, 16) > now) return false;
      // Midnight stands for "no time given": the whole last day.
      return end.slice(11, 16) === "00:00" ? today <= end.slice(0, 10) : now < end.slice(0, 16);
    })?.exam;

  const upcoming = active.map(({ semester }) => semester.start).filter((start) => start > today && start <= addDays(today, START_DAYS));
  const next = upcoming.sort()[0];

  const group = (reason: Reason, title: string, hint: string, from: readonly Course[], noteOf: (course: Course) => string | undefined): Group => {
    const students = new Map<number, Record<number, string>>();
    for (const course of from) {
      const note = noteOf(course);
      if (note !== undefined) students.set(course.studentId, { ...students.get(course.studentId), [course.id]: note });
    }
    return { reason, title, hint, students: [...students].map(([id, about]) => ({ id, courses: about })) };
  };
  return [
    group("due", "오늘 출석이 마감돼요", "마감인 주차를 아직 다 안 들음", running, ({ weeks }) => {
      const due = weeks.filter((week) => !week.exam && !week.attended && week.end === today);
      return due.length > 0 ? due.map((week) => `${week.num}주차 오늘 마감`).join(", ") : undefined;
    }),
    group("exam", "시험을 아직 안 봤어요", "지금이 시험 기간", running, (course) => {
      const exam = openExam(course);
      return exam && `${exam} 기간`;
    }),
    group("not_started", "진도가 아직 0%예요", "개강하고 1주일이 지남", running, (course) =>
      course.progress === 0 && addDays(course.semester.start, 7) <= today && canAttend(course) ? `${koreanDate(course.semester.start)} 개강` : undefined,
    ),
    group("missed", `${MISSED_WEEKS}주 이상 빠졌어요`, `한 과목에서 지난 주차 ${MISSED_WEEKS}번 이상`, running, (course) => {
      const missed = course.weeks.filter((week) => !week.exam && !week.attended && week.end < today).length;
      return missed >= MISSED_WEEKS && canAttend(course) ? `지난 출석 ${missed}번 빠짐` : undefined;
    }),
    group("start", next ? `${koreanDate(next)}에 개강해요` : "", "개강 전에 미리 인사", next ? active : [], (course) => (course.semester.start === next ? "개강 예정" : undefined)),
  ].filter(({ students }) => students.length > 0);
}

const CALLED = ["님", "씨", "학생", "학우", "회원", "아", "야"];
/** A student's name, id or any phone number typed into a text that would go to the AI; null when there is none. */
export function personalPart(text: string, names: readonly string[]): string | null {
  const own = text.normalize("NFKC").replace(/\{[^{}\n]*\}/g, "|"); // {담당자} and the like are no names
  for (const [found] of own.matchAll(/\+?\d[\d\s().+\-‐-―]{7,}\d/g)) if (/^(82|0)\d{8,11}$/.test(found.replace(/\D/g, ""))) return found;
  const flat = own.replace(/\s/g, "").toLowerCase();
  const called = (name: string) => CALLED.some((after) => flat.includes(name + after));
  return (
    names.find((item) => {
      const name = item.normalize("NFKC").replace(/\s/g, "").toLowerCase();
      // Two letters can be an ordinary word (이수, 수강): only when somebody is addressed by them. "길동님" is 홍길동.
      return name.length >= 3 ? flat.includes(name) || (/^[가-힣]{3}$/.test(name) && called(name.slice(1))) : name.length === 2 && called(name);
    }) ?? null
  );
}
