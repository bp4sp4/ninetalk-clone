// The seven automatic notices: who gets which one on a given day,
// and how their text is filled in. Pure: no clock, database or network here.
import type { Course } from "../sd/types";

export const RULE_KINDS = ["start", "not_started", "exam_before", "exam_absent", "attendance", "end", "admin"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];
export const isRuleKind = (value: unknown): value is RuleKind => RULE_KINDS.includes(value as RuleKind);

export const RULE_INFO: Record<RuleKind, { label: string; when: string; who: string; defaultTime: string; draft: string }> = {
  start: {
    label: "개강 안내",
    when: "개강일",
    who: "그날 개강하는 학생",
    defaultTime: "10:00",
    draft:
      "{이름}님, 안녕하세요. 한평생교육원입니다.\n오늘 {학기} 수업이 시작됩니다.\n\n과목: {과목}\n학습 기간: {학습기간}\n중간고사: {중간고사기간}\n기말고사: {기말고사기간}",
  },
  not_started: {
    label: "진도 0% 안내",
    when: "개강하고 7일째",
    who: "그때까지 진도가 0%인 학생 (출석 미달 안내와 겹치면 한 통만 감)",
    defaultTime: "10:00",
    draft:
      "{이름}님, 안녕하세요. 한평생교육원입니다.\n{개강일}에 개강했는데 아직 강의를 시작하지 않으셔서 안내드립니다.\n\n과목: {과목}\n{주차} 출석 인정 마감: {출석마감}\n\n마감 전에 들어 주시면 출석으로 인정됩니다.",
  },
  exam_before: {
    label: "시험 안내",
    when: "시험 시작 전날",
    who: "아직 시험을 안 본 학생",
    defaultTime: "10:00",
    draft:
      "{이름}님, 안녕하세요. 한평생교육원입니다.\n{시험시작일}부터 {시험}가 시작됩니다.\n\n과목: {과목}\n시작: {시험시작}\n마감: {시험마감}\n\n기간 안에 꼭 응시해 주세요.",
  },
  exam_absent: {
    label: "시험 미응시",
    when: "시험 마지막 날",
    who: "아직 시험을 안 본 학생",
    defaultTime: "09:00",
    draft:
      "{이름}님, 안녕하세요. 한평생교육원입니다.\n{시험} 응시 기록이 아직 없어 안내드립니다.\n\n과목: {과목}\n마감: {시험마감일시}\n\n마감 전에 응시해 주세요.",
  },
  attendance: {
    label: "출석 미달",
    when: "주차가 열리고 7일째",
    who: "그 주차를 다 듣지 않은 학생 (시험 주차 제외)",
    defaultTime: "10:00",
    draft:
      "{이름}님, 안녕하세요. 한평생교육원입니다.\n{주차} 강의를 아직 다 듣지 않으셔서 안내드립니다.\n\n과목: {과목}\n출석 인정 마감: {출석마감}\n\n마감 전에 들어 주시면 출석으로 인정됩니다.",
  },
  end: {
    label: "다음 학기 일정",
    when: "종강일",
    who: "그날 종강하는 학생",
    defaultTime: "10:00",
    draft: "{이름}님, 안녕하세요. 한평생교육원입니다.\n{학기} 수강하시느라 고생 많으셨습니다.\n\n다음 학기 일정을 안내드립니다.",
  },
  admin: {
    label: "행정 절차",
    when: "직접 정한 날짜 (1년에 4번)",
    who: "그날 수강 중인 학생",
    defaultTime: "10:00",
    draft:
      "{이름}님, 안녕하세요. 한평생교육원입니다.\n{분기} 학습자등록과 학점인정신청 기간을 안내드립니다.\n\n신청 기간: {신청시작} ~ {신청마감}\n서류 제출 마감: {서류마감}\n\n궁금한 점은 담당자에게 말씀해 주세요.",
  },
};

export const TOKENS = [
  "{이름}", "{과목}", "{학기}", "{진도율}", "{개강일}", "{종강일}", "{시험}", "{시험시작일}", "{시험시작}", "{시험마감}", "{시험마감일시}", "{주차}", "{출석마감}",
  "{학습기간}", "{중간고사기간}", "{기말고사기간}", "{분기}", "{신청시작}", "{신청마감}", "{서류마감}", "{담당자}", "{담당자번호}",
] as const;
export type Token = (typeof TOKENS)[number];

const BASE_TOKENS: Token[] = ["{이름}", "{과목}", "{학기}", "{진도율}", "{개강일}", "{종강일}", "{학습기간}", "{중간고사기간}", "{기말고사기간}", "{담당자}", "{담당자번호}"];
const EXAM_TOKENS: Token[] = ["{시험}", "{시험시작일}", "{시험시작}", "{시험마감}", "{시험마감일시}"];
/** Tokens that have a value for a rule; the others would be empty for everybody. */
export const tokensFor = (kind: RuleKind | null): Token[] =>
  kind === "exam_before" || kind === "exam_absent"
    ? [...BASE_TOKENS, ...EXAM_TOKENS]
    : kind === "attendance" || kind === "not_started"
      ? [...BASE_TOKENS, "{주차}", "{출석마감}"]
      : kind === "admin"
        ? [...BASE_TOKENS, "{분기}", "{신청시작}", "{신청마감}", "{서류마감}"]
        : BASE_TOKENS;

/** Anything in braces that will not be filled in, e.g. a typo such as {이름 } or {시험일}. */
export const unknownTokens = (text: string, allowed: readonly string[]): string[] => [
  ...new Set((text.match(/\{[^{}\n]*\}/g) ?? []).filter((token) => !allowed.includes(token) && token !== CARE_START && token !== CARE_END)),
];

/** What stands between these two goes only to students marked as 올케어반. */
export const CARE_START = "{올케어반 시작}";
export const CARE_END = "{올케어반 끝}";
const CARE_PART = /\{올케어반 시작\}\n?([\s\S]*?)\{올케어반 끝\}\n?/g;
/**
 * The students in 올케어반: everybody but 보훈대상자, as the SD site says (2026-12-18). For a student it says nothing
 * about (an office not yet sending it), the marks made by hand.
 */
export function careOf(courses: readonly Pick<Course, "studentId" | "veteran">[], marked: ReadonlySet<number>): Set<number> {
  const veteran = veteransOf(courses);
  const ids = new Set(courses.map((course) => course.studentId));
  return new Set(
    [...ids].filter((id) => {
      const is = veteran.get(id);
      return is === undefined ? marked.has(id) : !is;
    }),
  );
}
/** student id -> 보훈대상자 or not; left out when the SD site does not say. One course saying yes is enough. */
export function veteransOf(courses: readonly Pick<Course, "studentId" | "veteran">[]): Map<number, boolean> {
  const veteran = new Map<number, boolean>();
  for (const { studentId, veteran: is } of courses) if (is !== null) veteran.set(studentId, is || veteran.get(studentId) === true);
  return veteran;
}

/**
 * What the student list says about a course's weeks: its two exam weeks with their dates, and the weeks opened so far
 * that were not attended. The SD site makes week 8 and the last week the exams (as its classroom does) and keeps the
 * exam dates per semester: dates moved for a holiday show as they are, so the staff can see the change.
 */
export function weekNotes({ semester, weeks }: Pick<Course, "semester" | "weeks">, today: string) {
  const exams = weeks.filter((week) => week.exam).sort((a, b) => a.num - b.num);
  const span = (start: string | null, end: string | null) => {
    const short = (value: string) => `${Number(value.slice(5, 7))}/${Number(value.slice(8, 10))}`;
    return start ? `${short(start)}~${end ? short(end) : ""}` : null;
  };
  return {
    midWeek: exams.length > 1 ? exams[0].num : null,
    midDates: span(semester.midStart, semester.midEnd),
    finalWeek: exams.length > 0 ? exams[exams.length - 1].num : null,
    finalDates: span(semester.finalStart, semester.finalEnd),
    missed: weeks.filter((week) => !week.exam && !week.attended && week.start <= today).map((week) => week.num).sort((a, b) => a - b),
  };
}

/** The template for one student: with or without the 올케어반 parts. */
export const forStudent = (template: string, allCare: boolean) =>
  template.includes(CARE_START) ? template.replace(CARE_PART, (_, part: string) => (allCare ? part : "")).trim() : template;
/** A start without its end, or the other way round: nobody can tell who the text is for. */
export const careBroken = (template: string) => {
  const rest = template.replace(CARE_PART, (_, part: string) => part);
  return rest.includes(CARE_START) || rest.includes(CARE_END);
};

/** "20oo년", "ㅇ월 ㅇ일", "0월 0일", "010-oooo-oooo": places somebody still had to fill in. */
export const blankLeft = (text: string): string | null => /(?<![a-z])[o○]{2,}(?![a-z])|ㅇ{2,}|ㅇ(?=월(?!요일)|일(?![시정자])|주차)|(?<![\d:.-])0{1,2}(?=월|일(?!\s*(?:때|경우|수)))/i.exec(text)?.[0] ?? null;

// ---------- dates ("YYYY-MM-DD") ----------

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
/** 0 = Sunday … 6 = Saturday */
export const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

const DAY_NAMES = "일월화수목금토";
export const koreanDate = (value: string) => {
  const date = value.slice(0, 10);
  const [, m, d] = date.split("-").map(Number);
  return `${m}월 ${d}일(${DAY_NAMES[weekday(date)]})`;
};
/** "26.12.24(목)" */
const shortDate = (value: string) => `${value.slice(2, 4)}.${value.slice(5, 7)}.${value.slice(8, 10)}(${DAY_NAMES[weekday(value.slice(0, 10))]})`;
const shortRange = (start: string | null, end: string | null) => (start && end ? `${shortDate(start)} ~ ${shortDate(end)}` : null);
const timeOf = (value: string) => (value.slice(11, 16) === "00:00" ? "" : value.slice(11, 16));
const koreanDateTime = (value: string) => `${koreanDate(value)} ${timeOf(value)}`.trim();

/** "시험 안내를", "다음 학기 일정을" */
export const withObject = (word: string) => word + ((word.charCodeAt(word.length - 1) - 0xac00) % 28 === 0 ? "를" : "을");

// ---------- who gets what ----------

/** 004001 수강 대기, 004002 수강 중, 004003 미수료, 004004 수료, 004005 취소. */
const ACTIVE = new Set(["004001", "004002"]);
export const isActive = (course: Course) => ACTIVE.has(course.status);
/** On the last day the SD site may already have closed the course. */
const ENDED = new Set(["004001", "004002", "004003", "004004"]);

/** Still gets something, or will on the last day: the tie to a KakaoTalk friend is in use. */
export const mayStillGet = (course: Course, today: string) => isActive(course) || (ENDED.has(course.status) && course.semester.end >= today);

/** One application period of the 행정 절차 notice: the day it goes out, and what its text says. */
export type AdminPeriod = { date: string; from: string; to: string; docs: string };

const longDate = (date: string) => `${date.slice(0, 4)}년 ${koreanDate(date)}`;
/** The values that are the same for every student. */
export const commonValues = (sender: { name: string; phone: string }, period?: AdminPeriod): Partial<Record<Token, string>> => ({
  "{담당자}": sender.name,
  "{담당자번호}": sender.phone,
  ...(period && {
    "{분기}": `${period.from.slice(0, 4)}년 ${Math.ceil(Number(period.from.slice(5, 7)) / 3)}분기`,
    "{신청시작}": longDate(period.from),
    "{신청마감}": longDate(period.to),
    "{서류마감}": longDate(period.docs),
  }),
});

type Extra = { exam?: string; examStart?: string | null; examEnd?: string | null; week?: number; weekEnd?: string };
/** key: the notice's identity for "once per student"; it has no date, so moving an exam does not send it twice. */
type Match = { key: string; course: Course; extra: Extra };

export function matchesOn(kind: RuleKind, course: Course, date: string, adminDates: readonly string[] = []): Match[] {
  if (kind === "end" ? !ENDED.has(course.status) : !isActive(course)) return [];
  const { semester } = course;
  const found: Match[] = [];
  const add = (key: string, extra: Extra = {}) => found.push({ key: `${kind}:${semester.id}:${key}`, course, extra });

  if (kind === "start" && semester.start === date) add("start");
  if (kind === "end" && semester.end === date) add("end");
  if (kind === "admin" && adminDates.includes(date) && semester.start <= date && date <= semester.end) {
    // Not per semester: one notice per student and date even when two of their semesters overlap.
    found.push({ key: `admin:${date}`, course, extra: {} });
  }
  if (kind === "exam_before" || kind === "exam_absent") {
    const exams = [
      { id: "mid", exam: "중간고사", taken: course.midTaken, examStart: semester.midStart, examEnd: semester.midEnd },
      { id: "final", exam: "기말고사", taken: course.finalTaken, examStart: semester.finalStart, examEnd: semester.finalEnd },
    ];
    for (const { id, exam, taken, examStart, examEnd } of exams) {
      if (taken || !examStart) continue;
      const first = examStart.slice(0, 10);
      // The text says "ends today". Exams run from Thursday to Monday, so this is the Monday the staff asked for.
      const due = kind === "exam_before" ? addDays(first, -1) : examEnd?.slice(0, 10);
      if (due === date) add(id, { exam, examStart, examEnd });
    }
  }
  if (kind === "not_started" && course.progress === 0 && addDays(semester.start, 7) === date) {
    // The key of that week's attendance notice: it is about the same missing lectures, so a student gets one of the two.
    const week = course.weeks.filter((item) => !item.exam && item.start <= date && date <= item.end).sort((a, b) => a.end.localeCompare(b.end))[0];
    // Attended although the progress says 0%: not "nothing done", and the next week's notice would lose its key.
    if (week?.attended) return found;
    if (week) found.push({ key: `attendance:${semester.id}:week${week.num}`, course, extra: { week: week.num, weekEnd: week.end } });
    else add("start");
  }
  if (kind === "attendance") {
    for (const week of course.weeks) {
      if (!week.exam && !week.attended && addDays(week.start, 7) === date && date <= week.end) add(`week${week.num}`, { week: week.num, weekEnd: week.end });
    }
  }
  return found;
}

/**
 * A week after the start, 진도 0% and 출석 미달 are about the same week. A student gets one of the two, and it names all
 * the courses: 진도 0% when nothing at all was done in that semester, 출석 미달 when only some courses are untouched.
 * The students (as targetsOn's) of one of the two notices that the other one takes.
 */
export function takenByOther(kind: "not_started" | "attendance", courses: readonly Course[], date: string): Set<string> {
  const other = kind === "attendance" ? "not_started" : "attendance";
  const begun = new Set(courses.filter((course) => isActive(course) && course.progress !== 0).map(studentSemester));
  return new Set(courses.filter((course) => matchesOn(other, course, date).length > 0 && begun.has(studentSemester(course)) === (other === "attendance")).map(studentSemester));
}
export const studentSemester = (course: Course) => `${course.studentId}:${course.semester.id}`;

export type Target = { studentId: number; loginId: string; name: string; keys: string[]; matches: Match[] };

/**
 * One target per student: several courses with the same notice become one message. Exam and week notices are one per
 * student and semester, because two semesters have different dates and the message could not say which is which.
 */
export function targetsOn(kind: RuleKind, courses: readonly Course[], date: string, adminDates: readonly string[] = []): Target[] {
  const targets = new Map<string, Target>();
  const perSemester = kind === "exam_before" || kind === "exam_absent" || kind === "attendance" || kind === "not_started";
  for (const course of courses) {
    const id = perSemester ? `${course.studentId}:${course.semester.id}` : String(course.studentId);
    for (const match of matchesOn(kind, course, date, adminDates)) {
      const target = targets.get(id) ?? {
        studentId: course.studentId,
        loginId: course.loginId,
        name: course.name,
        keys: [],
        matches: [],
      };
      if (!target.keys.includes(match.key)) target.keys.push(match.key);
      target.matches.push(match);
      targets.set(id, target);
    }
  }
  return [...targets.values()];
}

const WEEK_TOKENS = ["{주차}", "{출석마감}"];

/**
 * For a message written by hand: the courses its text is about. With an exam token, only the courses of the student's
 * next exam (not taken, not over); with a week token, only those of the open week that closes first. Never mixes two
 * exams or two weeks in one message: their dates would not say which is which.
 */
export function manualMatches(text: string, courses: readonly Course[], date: string): { course: Course; extra: Extra }[] {
  const has = (tokens: string[]) => tokens.some((token) => text.includes(token));
  let matches = courses.map((course) => ({ course, extra: {} as Extra }));
  const firstOnly = (options: { course: Course; extra: Extra; sort: string; same: string }[]) => {
    options.sort((a, b) => a.sort.localeCompare(b.sort));
    matches = options.filter((option) => option.same === options[0].same).map(({ course, extra }) => ({ course, extra }));
  };
  if (has(EXAM_TOKENS)) {
    firstOnly(
      matches.flatMap(({ course }) => {
        const { semester } = course;
        return [
          { exam: "중간고사", taken: course.midTaken, examStart: semester.midStart, examEnd: semester.midEnd },
          { exam: "기말고사", taken: course.finalTaken, examStart: semester.finalStart, examEnd: semester.finalEnd },
        ]
          .filter(({ taken, examStart, examEnd }) => !taken && examStart && (examEnd ?? examStart).slice(0, 10) >= date)
          .map(({ exam, examStart, examEnd }) => ({ course, extra: { exam, examStart, examEnd }, sort: examStart!, same: `${exam} ${examStart} ${examEnd}` }));
      }),
    );
  }
  if (has(WEEK_TOKENS)) {
    firstOnly(
      matches.flatMap(({ course, extra }) =>
        course.weeks
          .filter((week) => !week.exam && !week.attended && week.start <= date && date <= week.end)
          .map((week) => ({ course, extra: { ...extra, week: week.num, weekEnd: week.end }, sort: `${week.end} ${String(week.num).padStart(3, "0")}`, same: `${week.num} ${week.end}` })),
      ),
    );
  }
  return matches;
}

/** The exam of a 시험 미응시 notice has closed ("YYYY-MM-DD HH:MM" in local time): asking for it now would be wrong. */
export const examOver = ({ extra: { examEnd } }: Pick<Match, "extra">, now: string) => Boolean(examEnd && timeOf(examEnd) && examEnd.slice(0, 16) <= now);

const DATE_TOKENS = [...EXAM_TOKENS, ...WEEK_TOKENS, "{개강일}", "{종강일}", "{학습기간}", "{중간고사기간}", "{기말고사기간}"];
/**
 * For a message written by hand from a notice's text: "내일" or "오늘" that does not fit any of the dates it is about,
 * e.g. "금일 종료" two days before the exam closes. Null when it fits, or when the text is not about a date.
 */
export function dayWordProblem(template: string, text: string, matches: readonly { course: Course; extra: Extra }[], today: string): string | null {
  if (!DATE_TOKENS.some((token) => template.includes(token))) return null;
  const on = (date: string, values: (string | null | undefined)[]) => values.some((value) => value?.slice(0, 10) === date);
  const ends = matches.flatMap(({ course, extra }) => (extra.exam ? [extra.examEnd] : extra.weekEnd ? [extra.weekEnd] : [course.semester.end]));
  const starts = matches.flatMap(({ course, extra }) => (extra.exam ? [extra.examStart] : [course.semester.start]));
  const all = [...starts, ...ends];
  const starting = /내일[^\n]{0,20}(시작|부터)/.exec(text);
  if (starting && !on(addDays(today, 1), starts)) return starting[0];
  const tomorrow = /내일/.exec(text);
  if (tomorrow && !on(addDays(today, 1), all)) return tomorrow[0];
  const ending = /(오늘|금일)[^\n]{0,12}(종료|마감|끝)/.exec(text);
  if (ending && !on(today, ends)) return ending[0];
  const now = /오늘|금일/.exec(text);
  return now && !on(today, all) ? now[0] : null;
}

// ---------- text ----------

const unique = (values: (string | null | undefined)[]) => [...new Set(values.filter((value): value is string => Boolean(value)))].join(", ");
const percent = (value: number) => `${Math.round(value * 10) / 10}%`;

/** Without a time of day, students would take it for midnight: no value, so nobody gets a text with a wrong deadline. */
const examEndOf = ({ examEnd }: Extra) => (examEnd && timeOf(examEnd) ? examEnd : null);

/** The values for one student's message; "" when the SD site has none. */
export function tokenValues(name: string, matches: readonly { course: Course; extra?: Extra }[], common: Partial<Record<Token, string>> = {}): Record<Token, string> {
  const courses = matches.map((match) => match.course).filter((course, index, all) => all.findIndex((other) => other.id === course.id) === index);
  const extras = matches.map((match) => match.extra ?? {});
  const progress = courses.filter((course) => course.progress !== null);
  return {
    "{이름}": name,
    "{과목}": unique(courses.map((course) => course.lecture)),
    "{학기}": unique(courses.map((course) => course.semester.name)),
    "{진도율}":
      progress.length < courses.length
        ? ""
        : progress.length === 1
          ? percent(progress[0].progress!)
          : progress.map((course) => `${course.lecture} ${percent(course.progress!)}`).join(", "),
    "{개강일}": unique(courses.map((course) => koreanDate(course.semester.start))),
    "{종강일}": unique(courses.map((course) => koreanDate(course.semester.end))),
    "{시험}": unique(extras.map((extra) => extra.exam)),
    "{시험시작일}": unique(extras.map((extra) => extra.examStart && koreanDate(extra.examStart))),
    "{시험시작}": unique(extras.map((extra) => extra.examStart && koreanDateTime(extra.examStart))),
    "{시험마감}": unique(extras.map((extra) => examEndOf(extra) && koreanDateTime(extra.examEnd!))),
    "{시험마감일시}": unique(extras.map((extra) => examEndOf(extra) && `${extra.examEnd!.slice(0, 4)}년 ${koreanDateTime(extra.examEnd!)}`)),
    "{주차}": unique(extras.map((extra) => (extra.week === undefined ? null : `${extra.week}주차`))),
    "{출석마감}": unique(extras.map((extra) => extra.weekEnd && koreanDate(extra.weekEnd))),
    "{학습기간}": unique(courses.map(({ semester }) => shortRange(semester.start, semester.end))),
    "{중간고사기간}": unique(courses.map(({ semester }) => shortRange(semester.midStart, semester.midEnd))),
    "{기말고사기간}": unique(courses.map(({ semester }) => shortRange(semester.finalStart, semester.finalEnd))),
    "{분기}": "",
    "{신청시작}": "",
    "{신청마감}": "",
    "{서류마감}": "",
    "{담당자}": "",
    "{담당자번호}": "",
    ...common,
  };
}

/** Fills the tokens in one pass (a name that looks like a token is not filled again); missing: tokens without a value. */
export function fillTemplate(template: string, values: Record<string, string>): { text: string; missing: string[] } {
  const missing = new Set<string>();
  const text = template.replace(/\{[^{}\n]*\}/g, (token) => {
    if (!(token in values)) return token;
    if (!values[token]) missing.add(token);
    return values[token];
  });
  return { text, missing: [...missing] };
}

/**
 * The same for a message written by hand, where nothing stands in the way of sending: a token without a value takes what
 * was typed for it (fills), and stays as it is when nothing was. open: the tokens that stayed, or got a typed value.
 */
export function fillByHand(template: string, values: Record<string, string>, fills: Record<string, string>): { text: string; open: string[]; left: string[] } {
  const open = new Set<string>();
  const left = new Set<string>();
  const text = template.replace(/\{[^{}\n]*\}/g, (token) => {
    if (Object.hasOwn(values, token) && values[token]) return values[token];
    if (token === CARE_START || token === CARE_END) return left.add(token), token;
    open.add(token);
    if (Object.hasOwn(fills, token) && fills[token].trim()) return fills[token];
    return left.add(token), token;
  });
  return { text, open: [...open], left: [...left] };
}
