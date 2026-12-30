import { Suspense } from "react";
import { PanelSkeleton } from "@/components/page-header";
import { dueToday, getRules, getSender } from "@/lib/auto/store";
import { commonValues, RULE_INFO } from "@/lib/auto/rules";
import { localDate, localMinute } from "@/lib/auto/schedule";
import { getFriends, getGroups, getSavedTexts } from "@/lib/data";
import { callName, isCalled } from "@/lib/payers";
import { requireUser } from "@/lib/auth";
import { isActive, veteransOf, weekNotes } from "@/lib/auto/rules";
import { allCareStudents, autoOffStudents, currentSnapshot, doubtsNow, loadProblem, messagedToday, refreshSnapshot, snapshotProblem, studentLinks } from "@/lib/students";
import { groupsOn } from "@/lib/today";
import { absentOf } from "@/lib/leads";
import { linkSure, officeTexts, storedLeads, vias } from "@/lib/office-leads";
import { NoStudents } from "./no-students";
import { StudentsView, type Student } from "./students-view";

async function StudentsPanel() {
  const friends = await getFriends(); // also makes this render per request
  // Right after the token was entered there is no list yet: get it now instead of showing an empty page.
  const snapshot = currentSnapshot() ?? (await refreshSnapshot().catch(() => null));
  if (!snapshot) return <NoStudents reason={loadProblem()} />;

  const now = new Date();
  const today = localDate(now);
  const rules = getRules();
  const links = studentLinks();
  const off = autoOffStudents();
  const allCare = allCareStudents(snapshot.courses);
  const veterans = veteransOf(snapshot.courses);
  const messaged = messagedToday();
  const doubt = doubtsNow((await requireUser()).id);
  const due = dueToday(snapshot, now);
  const students = new Map<number, Student>();
  for (const course of snapshot.courses) {
    if (!isActive(course)) continue; // canceled or finished: not somebody to write to about this course
    const student = students.get(course.studentId) ?? {
      id: course.studentId,
      loginId: course.loginId,
      name: course.name,
      kakaoName: links.get(course.studentId) ?? null,
      doubt: links.has(course.studentId) ? null : doubt({ id: course.studentId, name: course.name }),
      autoOff: off.has(course.studentId),
      allCare: allCare.has(course.studentId),
      veteran: veterans.get(course.studentId) ?? null,
      weekNotes: {},
      busy: messaged.students.get(course.studentId) ?? messaged.names.get(links.get(course.studentId) ?? course.name) ?? (due.has(course.studentId) ? `${due.get(course.studentId)} 자동발송 예정` : null),
      courses: [],
    };
    // Only the weeks that can still be attended: the others are not needed there, and there are many.
    student.weekNotes[course.id] = weekNotes(course, today);
    student.courses.push({ ...course, weeks: course.weeks.filter((week) => !week.exam && !week.attended && week.start <= today && today <= week.end) });
    students.set(course.studentId, student);
  }
  // Registered KakaoTalk friends who are none of these students can be written to as well. Ids below zero: friend ids.
  const taken = new Set([...students.values()].map((student) => student.kakaoName));
  const guests = new Map<string, Student>();
  for (const { id, name } of friends) {
    if (taken.has(name) || guests.has(name)) continue;
    const busy = messaged.names.get(name) ?? [...messaged.byName].find(([student]) => isCalled(name, student))?.[1] ?? null;
    guests.set(name, { id: -id, loginId: "", name: callName(name), kakaoName: name, doubt: null, autoOff: false, allCare: false, veteran: null, weekNotes: {}, busy, courses: [] });
  }
  const friendGroups = (await getGroups())
    .map(({ id, label }) => ({ id, name: label, names: friends.filter((friend) => friend.groupIds.includes(id)).map((friend) => friend.name) }))
    .filter((group) => group.names.length > 0);
  const texts = await officeTexts();
  const leads = storedLeads();
  const matches = leads?.people.some(absentOf) ? linkSure(leads, friends.map((friend) => friend.name)) : [];
  const absent = matches.flatMap((match, index) => {
    const { name, rows } = leads!.people[index];
    const since = absentOf(leads!.people[index]);
    return since ? [{ ...since, key: rows[0].id, name, kakaoName: match.state === "linked" ? match.kakaoName : null }] : [];
  });
  const via = vias();
  // By hand, the 행정 절차 text is about the period that is open or comes next.
  const period = rules.find((rule) => rule.kind === "admin")!.periods.filter((item) => item.to >= today).sort((a, b) => a.from.localeCompare(b.from))[0];
  return (
    <StudentsView
      common={commonValues(getSender(snapshot.manager), period)}
      students={[...students.values()].sort((a, b) => a.name.localeCompare(b.name, "ko"))}
      guests={[...guests.values()]}
      friendGroups={friendGroups}
      stale={snapshotProblem(snapshot) !== ""}
      groups={groupsOn(snapshot.courses, localMinute(now))} // from all weeks: the ones that closed are left out above
      friendNames={friends.map((friend) => friend.name)}
      payers={snapshot.payers ?? []}
      templates={rules.map((rule) => ({ label: RULE_INFO[rule.kind].label, text: rule.text }))}
      officeTexts={texts}
      vias={via}
      absent={absent.sort((a, b) => b.on.localeCompare(a.on))}
      savedTexts={await getSavedTexts()}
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
