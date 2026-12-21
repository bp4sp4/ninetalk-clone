import type { Payer } from "../payers";

// The students as the office sends them (it reads them from the SD site), checked and joined into one row per course.

export type Semester = {
  id: number;
  name: string;
  /** Dates are "YYYY-MM-DD", date-times "YYYY-MM-DD HH:MM:SS", both Korean time as the SD site stores them. */
  start: string;
  end: string;
  midStart: string | null;
  midEnd: string | null;
  finalStart: string | null;
  finalEnd: string | null;
};

export type Week = { num: number; start: string; end: string; exam: boolean; attended: boolean };

export type Course = {
  id: number;
  studentId: number;
  loginId: string;
  name: string;
  lecture: string;
  progress: number | null;
  status: string;
  statusName: string;
  midTaken: boolean;
  finalTaken: boolean;
  /** Has a 보훈 coupon on the SD site (2026-12-21; before that, its 보훈대상 여부); null when the office does not say. */
  veteran: boolean | null;
  semester: Semester;
  weeks: Week[];
};

/** now: the office's clock when it answered; syncedAt: when the office last got the list from the SD site (both ms). */
export type Snapshot = { now: number; syncedAt: number; managerId: number; manager: string; courses: Course[]; /** Everybody of this manager who paid, also before or after these semesters; null: the office did not say. */ payers: Payer[] | null };

/** 074003 제출 완료, 074004 채점 완료; same test as the SD site's student list. */
const EXAM_TAKEN = new Set(["074003", "074004"]);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

class ShapeError extends Error {}

const num = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new ShapeError("number");
  return value;
};
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const day = (value: unknown): string => {
  const date = text(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ShapeError("date");
  return date;
};
/** The SD site stores "no date" as NULL or 1900-01-01. Anything else unknown is an error, not "no exam". */
const dateTime = (value: unknown): string | null => {
  if (value === null || value === "") return null;
  const raw = text(value);
  if (!/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}:\d{2})?$/.test(raw)) throw new ShapeError("date and time");
  if (raw.startsWith("1900-")) return null;
  return raw.length === 10 ? `${raw} 00:00:00` : raw;
};
const instant = (value: unknown): number => {
  const ms = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(ms)) throw new ShapeError("time");
  return ms;
};
const list = (value: unknown): unknown[] => {
  if (!Array.isArray(value)) throw new ShapeError("list");
  return value;
};

/** Only for finding friends, so a list that is missing or broken is left out instead of refusing the students. */
function parsePayers(value: unknown): Payer[] | null {
  if (!Array.isArray(value)) return null;
  const payers = value.flatMap((item) => {
    const [id, name, last4] = Array.isArray(item) ? item : [];
    return typeof id === "number" && text(name) ? [{ id, name: text(name), last4: /^\d{4}$/.test(text(last4)) ? text(last4) : "" }] : [];
  });
  return payers.length === value.length ? payers : null;
}

/** Returns null when the answer is not the expected shape: a half-read list must never be used for sending. */
export function parseSnapshot(body: unknown): Snapshot | null {
  try {
    if (!isObject(body) || body.ok !== true || body.api !== 1) return null;

    const semesters = new Map<number, Semester>();
    for (const item of list(body.semesters)) {
      if (!isObject(item)) return null;
      const id = num(item.id);
      semesters.set(id, {
        id,
        name: text(item.name),
        start: day(item.start),
        end: day(item.end),
        midStart: dateTime(item.midStart),
        midEnd: dateTime(item.midEnd),
        finalStart: dateTime(item.finalStart),
        finalEnd: dateTime(item.finalEnd),
      });
    }

    const weeks = new Map<number, Omit<Week, "attended">[]>();
    for (const item of list(body.weeks)) {
      const [semester, week, start, end, exam] = list(item);
      const of = weeks.get(num(semester)) ?? [];
      of.push({ num: num(week), start: day(start), end: day(end), exam: exam === 1 });
      weeks.set(num(semester), of);
    }

    const attended = new Map<number, Set<number>>();
    for (const item of list(body.attended)) {
      const [course, ...done] = list(item).map(num);
      attended.set(course, new Set(done));
    }

    const courses = list(body.courses).map((item): Course => {
      if (!isObject(item)) throw new ShapeError("course");
      const id = num(item.id);
      if (typeof item.mid !== "string" || typeof item.final !== "string") throw new ShapeError("exam"); // never "not taken" by accident
      const semester = semesters.get(num(item.semester));
      const name = text(item.name);
      if (!semester || !name) throw new ShapeError("course");
      const done = attended.get(id);
      return {
        id,
        studentId: num(item.studentId),
        loginId: text(item.loginId),
        name,
        lecture: text(item.lecture),
        progress: typeof item.progress === "number" ? item.progress : null,
        status: text(item.status),
        statusName: text(item.statusName),
        midTaken: EXAM_TAKEN.has(text(item.mid)),
        finalTaken: EXAM_TAKEN.has(text(item.final)),
        veteran: typeof item.veteran === "boolean" ? item.veteran : null,
        semester,
        weeks: (weeks.get(semester.id) ?? []).map((week) => ({ ...week, attended: done?.has(week.num) ?? false })),
      };
    });

    if (!isObject(body.manager)) return null;
    return { now: instant(body.now), syncedAt: instant(body.syncedAt), managerId: num(body.manager.id), manager: text(body.manager.name), courses, payers: parsePayers(body.payers) };
  } catch (error) {
    if (error instanceof ShapeError) return null;
    throw error;
  }
}
