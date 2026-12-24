// The filters about progress and exams on 학생 카톡. Several can be chosen, as on the office's lists. Pure.
import type { Course } from "./sd/types";

type Filter = { field: "progress" | "exam"; label: string; test: (course: Course) => boolean };
export const CONDITIONS = {
  under50: { field: "progress", label: "50% 미만", test: (course) => course.progress !== null && course.progress < 50 },
  under80: { field: "progress", label: "80% 미만", test: (course) => course.progress !== null && course.progress < 80 },
  mid: { field: "exam", label: "중간고사 안 봄", test: (course) => !course.midTaken },
  final: { field: "exam", label: "기말고사 안 봄", test: (course) => !course.finalTaken },
} as const satisfies Record<string, Filter>;
export type Condition = keyof typeof CONDITIONS;
const KEYS = Object.keys(CONDITIONS) as Condition[];
export const conditionsOf = (field: Filter["field"]) => KEYS.filter((key) => CONDITIONS[key].field === field);

/** Of one field any chosen one is enough; every field with something chosen has to fit. Nothing chosen: every course. */
export const meets = (course: Course, chosen: readonly Condition[]) =>
  (["progress", "exam"] as const).every((field) => {
    const wanted = chosen.filter((key) => CONDITIONS[key].field === field);
    return wanted.length === 0 || wanted.some((key) => CONDITIONS[key].test(course));
  });
