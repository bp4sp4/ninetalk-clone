import { Suspense } from "react";
import { PanelSkeleton } from "@/components/page-header";
import { getRules, getSender } from "@/lib/auto/store";
import { commonValues, RULE_INFO } from "@/lib/auto/rules";
import { localDate } from "@/lib/auto/schedule";
import { getFriends } from "@/lib/data";
import { isActive } from "@/lib/auto/rules";
import { allCareStudents, autoOffStudents, currentSnapshot, loadProblem, refreshSnapshot, snapshotProblem, studentLinks } from "@/lib/students";
import { NoStudents } from "./no-students";
import { StudentsView, type Student } from "./students-view";

async function StudentsPanel() {
  const friends = await getFriends(); // also makes this render per request
  // Right after the token was entered there is no list yet: get it now instead of showing an empty page.
  const snapshot = currentSnapshot() ?? (await refreshSnapshot().catch(() => null));
  if (!snapshot) return <NoStudents reason={loadProblem()} />;

  const today = localDate(new Date());
  const rules = getRules();
  const links = studentLinks();
  const off = autoOffStudents();
  const allCare = allCareStudents();
  const students = new Map<number, Student>();
  for (const course of snapshot.courses) {
    if (!isActive(course)) continue; // canceled or finished: not somebody to write to about this course
    const student = students.get(course.studentId) ?? {
      id: course.studentId,
      loginId: course.loginId,
      name: course.name,
      kakaoName: links.get(course.studentId) ?? null,
      autoOff: off.has(course.studentId),
      allCare: allCare.has(course.studentId),
      courses: [],
    };
    // Only the weeks that can still be attended: the others are not needed there, and there are many.
    student.courses.push({ ...course, weeks: course.weeks.filter((week) => !week.exam && !week.attended && week.start <= today && today <= week.end) });
    students.set(course.studentId, student);
  }
  // By hand, the 행정 절차 text is about the period that is open or comes next.
  const period = rules.find((rule) => rule.kind === "admin")!.periods.filter((item) => item.to >= today).sort((a, b) => a.from.localeCompare(b.from))[0];
  return (
    <StudentsView
      common={commonValues(getSender(snapshot.manager), period)}
      students={[...students.values()].sort((a, b) => a.name.localeCompare(b.name, "ko"))}
      friendNames={friends.map((friend) => friend.name)}
      templates={rules.map((rule) => ({ label: RULE_INFO[rule.kind].label, text: rule.text }))}
      manager={snapshot.manager}
      syncedAt={snapshot.syncedAt}
      problem={rules.some((rule) => rule.enabledAt !== null) ? "" : snapshotProblem(snapshot)} // with a notice on, the banner says it
      today={today}
    />
  );
}

export default function StudentsPage() {
  return (
    <Suspense fallback={<PanelSkeleton />}>
      <StudentsPanel />
    </Suspense>
  );
}
