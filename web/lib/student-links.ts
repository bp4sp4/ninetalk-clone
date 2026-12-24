import "server-only";
import { isActive, mayStillGet } from "./auto/rules";
import { localDate } from "./auto/schedule";
import { forgetEmptyRuns } from "./auto/store";
import { db } from "./db";
import { currentSnapshot } from "./students";

export const isStudent = (id: unknown): id is number => Number.isInteger(id) && (currentSnapshot()?.courses.some((course) => course.studentId === id) ?? false);

/**
 * Ties students to KakaoTalk friends by name; an empty name removes the tie. One that cannot be tied keeps what it had:
 * returns why, for the user. Call it inside a transaction.
 */
export function tieStudents(links: readonly { studentId: number; kakaoName: string }[]): string[] {
  const taken: string[] = [];
  const courses = currentSnapshot()?.courses ?? [];
  const today = localDate(new Date());
  for (const { studentId, kakaoName } of links) {
    const name = kakaoName.trim();
    // Two students on one friend: that friend would get the other one's notices.
    const other = name ? (db.prepare("SELECT student_id FROM student_links WHERE kakao_name = ? AND student_id != ?").get(name, studentId) as { student_id: number } | undefined) : undefined;
    const holder = other && courses.find((course) => course.studentId === other.student_id && mayStillGet(course, today));
    if (holder) {
      taken.push(`‘${name}’은(는) 이미 ${holder.name}(${holder.loginId}) 학생과 연결되어 있습니다.${isActive(holder) ? "" : ` 그 학생은 ${holder.statusName} 상태이고, 종강일이 지나면 바꿀 수 있습니다.`}`);
      continue;
    }
    // Somebody who left, canceled or finished would hold the name for ever.
    if (other) db.prepare("DELETE FROM student_links WHERE student_id = ?").run(other.student_id);
    db.prepare("DELETE FROM student_links WHERE student_id = ?").run(studentId);
    if (name) db.prepare("INSERT INTO student_links (student_id, kakao_name) VALUES (?, ?)").run(studentId, name);
  }
  forgetEmptyRuns();
  return taken;
}
