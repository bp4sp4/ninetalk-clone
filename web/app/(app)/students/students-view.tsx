"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { AttachmentsField } from "@/components/attachments-field";
import { useConfirm } from "@/components/confirm-sheet";
import { HistorySheet } from "@/components/history-sheet";
import { NoticeBar } from "@/components/notice-bar";
import { PickedOutside } from "@/components/picked-outside";
import { useAction } from "@/components/use-action";
import { deleteText, saveText } from "@/lib/actions";
import { attachmentsProblem } from "@/lib/attachments";
import { blankLeft, CARE_START, dayWordProblem, fillByHand, forStudent, manualMatches, TOKENS, tokenValues } from "@/lib/auto/rules";
import { MESSAGE_BREAK, messagesProblem, splitMessages } from "@/lib/message";
import { markReviewed, markSent, usePick } from "@/lib/pick";
import { findPayer, friendsOfStudents, isCalled, oddName, type Payer } from "@/lib/payers";
import type { SavedText } from "@/lib/data";
import type { Course } from "@/lib/sd/types";
import type { Wish } from "@/lib/office";
import { createStudentJob, draftText, linkStudents, reloadStudents, setAllCare, setAutoOff } from "@/lib/student-actions";
import { FIRST_TEXT, type Group, type Reason } from "@/lib/today";
import { MessagesField } from "./messages-field";
import { ReviewSheet, type ReviewItem } from "./review-sheet";

export type Student = { id: number; loginId: string; name: string; kakaoName: string | null;
  /** Why they must not be looked up in KakaoTalk by name (nameDoubts), while there is no KakaoTalk name. */
  doubt: string | null;
 autoOff: boolean; allCare: boolean; /** Got a 보훈 coupon on the SD site: not in 올케어반; null: it does not say, 올케어반 is marked by hand. */ veteran: boolean | null; /** course id -> its exam weeks and the weeks not attended so far. */ weekNotes: Record<number, { midWeek: number | null; midDates: string | null; finalWeek: number | null; finalDates: string | null; missed: number[] }>; /** Why not to write today without a look, e.g. "오늘 보냄". */ busy: string | null; courses: Course[] };

const CONDITIONS = {
  all: { label: "전체", test: () => true },
  under50: { label: "진도 50% 미만", test: (course: Course) => course.progress !== null && course.progress < 50 },
  under80: { label: "진도 80% 미만", test: (course: Course) => course.progress !== null && course.progress < 80 },
  mid: { label: "중간고사 안 봄", test: (course: Course) => !course.midTaken },
  final: { label: "기말고사 안 봄", test: (course: Course) => !course.finalTaken },
  guest: { label: "SD 회원 아님", test: () => false },
} as const;
type Condition = keyof typeof CONDITIONS;
/** What somebody was ticked for: the courses a filter showed then (none: all of them), and its condition. friend: the KakaoTalk name of a friend who is no student. */
type Tick = { courses: number[]; condition: Condition; friend?: string };
const ALL_COURSES: Tick = { courses: [], condition: "all" };

/** Which class a student is in: 보훈 on the SD site, or 올케어반. */
const CLASSES = {
  veteran: { label: "보훈특별반", test: (student: Student) => student.veteran === true },
  care: { label: "올케어반", test: (student: Student) => student.allCare },
} as const;
type StudentClass = keyof typeof CLASSES;

const NOBODY: string[] = [];
/** The course list's columns: 과목, 진도, 중간, 기말. */
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_2.75rem_5.25rem_5.25rem] gap-x-2";
/** "12/24" */
const shortDay = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

/** One exam of a course in a few letters: taken, over without it, or when it is. */
function Exam({ taken, dates, end, today }: { taken: boolean; dates: string | null | undefined; end: string | null; today: string }) {
  if (taken) return <span className="text-ok">응시</span>;
  if (end && end.slice(0, 10) < today) return <span className="font-medium text-danger">미응시</span>;
  return <span className="text-muted">{dates ?? "미응시"}</span>;
}

/** While nobody is chosen: only a {표시} the program does not know is worth asking about. */
const SHOWN_VALUES = Object.fromEntries(TOKENS.map((token) => [token, token]));
const DEFAULT_TEXT = "{이름}님, 안녕하세요. 한평생교육원입니다.\n";

const REASON_STYLE: Record<Reason, string> = {
  due: "bg-danger-soft text-danger",
  exam: "bg-danger-soft text-danger",
  not_started: "bg-warn-soft text-warn",
  missed: "bg-warn-soft text-warn",
  start: "bg-accent-soft text-accent",
};
/** A picked student: by id, because the KakaoTalk name may be given only now. Friends are picked by their KakaoTalk name. */
const studentKey = (id: number) => `student:${id}`;
const isAmong = (student: Student, names: ReadonlySet<string>) => names.has(student.kakaoName ?? "") || names.has(studentKey(student.id));
const WISH_LABELS: Partial<Record<Wish, string>> = { shorter: "더 짧게", softer: "더 부드럽게", again: "다시 쓰기" };

export function StudentsView({
  students,
  guests,
  friendGroups,
  groups,
  stale,
  friendNames,
  payers,
  templates,
  savedTexts,
  common,
  manager,
  syncedAt,
  problem: listProblem,
  today,
}: {
  students: Student[];
  /** Registered KakaoTalk friends who are not among the students; ids below zero. */
  guests: Student[];
  /** The groups made on the 가망·그룹 page, with KakaoTalk names. */
  friendGroups: { id: number; name: string; names: string[] }[];
  /** Who needs a message today, by reason. */
  groups: Group[];
  /** The list is too old for automatic sending. */
  stale: boolean;
  friendNames: string[];
  payers: Payer[];
  templates: { label: string; text: string }[];
  /** The staff's own texts. */
  savedTexts: SavedText[];
  /** Token values that are the same for everybody. */
  common: Partial<Record<string, string>>;
  manager: string;
  syncedAt: number;
  problem: string;
  today: string;
}) {
  const action = useAction();
  const { pending: saving, notice, setNotice, run } = action;
  const ai = useAction(); // its message stands next to its buttons, far below the page's own
  const pending = saving || ai.pending;
  const router = useRouter();
  const { ask, sheet } = useConfirm();

  // The app stays open for days: show the list the server has now (it asks the office every 10 minutes).
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), 5 * 60_000);
    return () => clearInterval(timer);
  }, [router]);

  const [query, setQuery] = useState("");
  const [semester, setSemester] = useState("");
  const [lecture, setLecture] = useState("");
  const [condition, setCondition] = useState<Condition>("all");
  const [studentClass, setStudentClass] = useState<StudentClass | null>(null);
  /** Everybody ticked, also those a search, filter or group hides now. */
  const [selected, setSelected] = useState<ReadonlyMap<number, Tick>>(new Map());
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);
  /** The student whose details are open. */
  const [opened, setOpened] = useState<number | null>(null);
  /** Whose sent messages are shown. */
  const [history, setHistory] = useState<Student | null>(null);
  /** The name being given to the text, to keep it. */
  const [newLabel, setNewLabel] = useState<string | null>(null);

  /** What everybody gets: one message or several (lib/message.ts). */
  const [template, setTemplate] = useState(DEFAULT_TEXT);
  const [activeBox, setActiveBox] = useState(0);
  /** Typed by hand for a {표시} that has no value for somebody. */
  const [fills, setFills] = useState<Record<string, string>>({});
  /** Texts changed by hand for one student; the others follow the template. */
  const [edited, setEdited] = useState<Record<number, string>>({});
  /** The person whose message is shown under the text. */
  const [previewAt, setPreviewAt] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  /** Who stands where in the review, from when it was opened. */
  const [reviewOrder, setReviewOrder] = useState<Map<number, number> | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [imageFirst, setImageFirst] = useState(false);
  /** The reason whose students are shown; null: everybody. */
  const [reason, setReason] = useState<Reason | null>(null);
  /** The people of a friend group, or the ones picked on the 가망·그룹 page: only they are shown. */
  const [picked, setPicked] = useState<{ groupId: number | null; title: string; names: Set<string>; from: string[] | null } | null>(null);
  /** Picked and not ticked yet: the list may still be the one from before they were registered. */
  const [toTick, setToTick] = useState<Set<string>>(new Set());
  /** The text the AI wrote last and the one it replaced. */
  const [written, setWritten] = useState<{ text: string; before: string } | null>(null);
  /** Every text the AI wrote for the open card: none of them stays when it closes. */
  const [aiTexts, setAiTexts] = useState<string[]>([]);
  /** What the AI just wrote, and for which card. */
  const [arrivedText, setArrivedText] = useState<{ reason: Reason; box: number; text: string; before: string } | null>(null);

  // A reason that is gone (the day is over, everybody has attended): nobody, not everybody.
  const group = useMemo(() => (reason ? (groups.find((item) => item.reason === reason) ?? { reason, title: "이제 챙길 학생이 없어요", hint: "", students: [] }) : null), [groups, reason]);
  const notes = useMemo(() => group && new Map(group.students.map((student) => [student.id, student.courses])), [group]);

  const semesters = useMemo(
    () => [...new Map(students.flatMap((student) => student.courses.map((course) => [course.semester.id, course.semester] as const))).values()].sort((a, b) => b.start.localeCompare(a.start)),
    [students],
  );
  const lectures = useMemo(
    () => [...new Set(students.flatMap((student) => student.courses.filter((course) => !semester || String(course.semester.id) === semester).map((course) => course.lecture)))].sort(),
    [students, semester],
  );

  // The courses that pass the filters: shown in the list, and the ones {과목} and {진도율} talk about.
  const coursesOf = useMemo(() => {
    const { test } = CONDITIONS[condition];
    return new Map(
      [...students, ...guests].map((student) => [
        student.id,
        student.courses.filter(
          (course) => (!semester || String(course.semester.id) === semester) && (!lecture || course.lecture === lecture) && test(course) && (!notes || notes.get(student.id)?.[course.id] !== undefined),
        ),
      ]),
    );
  }, [students, guests, semester, lecture, condition, notes]);
  if (arrivedText) {
    setArrivedText(null);
    // The card may have been closed meanwhile: then the text is not for whoever is shown now.
    if (arrivedText.reason === reason) {
      const text = arrivedText.before.split(MESSAGE_BREAK).map((part, index) => (index === arrivedText.box ? arrivedText.text : part)).join(MESSAGE_BREAK);
      setEdited({});
      setWritten({ text, before: arrivedText.before });
      setAiTexts((texts) => [...texts, arrivedText.text, text]);
      setTemplate(text);
    }
  }
  /** Who passes the filters; the search is on top of that. */
  const listed = useMemo(() => {
    // They have no courses: shown while no filter about courses is on.
    const others = !group && !studentClass && !semester && !lecture && (condition === "all" || condition === "guest") ? guests : [];
    return [...students.filter((student) => coursesOf.get(student.id)!.length > 0 && (!studentClass || CLASSES[studentClass].test(student))), ...others].filter((student) => !picked || isAmong(student, picked.names));
  }, [students, guests, coursesOf, group, semester, lecture, condition, studentClass, picked]);
  const listedIds = useMemo(() => new Set(listed.map((student) => student.id)), [listed]);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? listed.filter((student) => `${student.name} ${student.loginId} ${student.kakaoName ?? ""}`.toLowerCase().includes(q)) : listed;
  }, [listed, query]);
  const narrowed = semester !== "" || lecture !== "" || condition !== "all";
  /** Ticks these people too. Whoever is ticked already stays ticked for the same courses. */
  const tick = (people: Student[]) =>
    setSelected((current) => {
      const tickOf = (student: Student): Tick => (student.id < 0 ? { ...ALL_COURSES, friend: student.kakaoName! } : narrowed ? { courses: coursesOf.get(student.id)!.map((course) => course.id), condition } : ALL_COURSES);
      return new Map([...people.map((student) => [student.id, tickOf(student)] as const), ...current]);
    });
  // A ticked friend was linked to a student and is listed as that student now: the tick and a text of their own go along.
  const friendIds = useMemo(() => new Set(guests.map((guest) => guest.id)), [guests]);
  const linkedNow = new Map(
    [...selected].flatMap(([id, { friend }]) => {
      const student = friend && !friendIds.has(id) ? students.find((item) => item.kakaoName === friend) : undefined;
      return student ? [[id, student.id] as const] : [];
    }),
  );
  if (linkedNow.size > 0) {
    setSelected((current) => new Map([...[...linkedNow.values()].map((id) => [id, ALL_COURSES] as const), ...[...current].filter(([id]) => !linkedNow.has(id))]));
    setEdited((current) => {
      const own = Object.entries(current).map(([id, text]) => [Number(id), text] as const);
      return Object.fromEntries([...own.flatMap(([id, text]) => (linkedNow.has(id) ? [[linkedNow.get(id)!, text] as const] : [])), ...own.filter(([id]) => !linkedNow.has(id))]);
    });
  }
  const friendSet = useMemo(() => new Set(friendNames), [friendNames]);
  // The group was changed while this page was in the background: whoever left it is not written to any more.
  const live = picked?.groupId ? (friendGroups.find((item) => item.id === picked.groupId)?.names ?? NOBODY) : null;
  if (picked && live && live !== picked.from) {
    const names = new Set(live);
    const left = new Set([...students, ...guests].filter((student) => student.kakaoName !== null && picked.names.has(student.kakaoName) && !names.has(student.kakaoName)).map((student) => student.id));
    setPicked({ ...picked, names, from: live });
    setSelected((current) => new Map([...current].filter(([id]) => !left.has(id))));
    setToTick((current) => new Set([...[...current].filter((name) => names.has(name)), ...live.filter((name) => !picked.names.has(name))]));
  }
  const arrived = toTick.size > 0 ? [...students, ...guests].filter((student) => isAmong(student, toTick)) : [];
  if (arrived.length > 0) {
    // Not the ones a filter leaves out: "중간고사 안 봄" and a group means those of the group who have not.
    tick(arrived.filter((student) => listedIds.has(student.id)));
    setToTick((current) => new Set([...current].filter((name) => !arrived.some((student) => isAmong(student, new Set([name]))))));
  }
  /** The courses of a reason's student that are still the reason; else all. */
  const reasonCourses = (student: Student) => (notes ? student.courses.filter((course) => notes.get(student.id)?.[course.id] !== undefined) : student.courses);
  // Ticks stay when the list changes; PickedOutside names the ones out of sight. A reason's text is for its students only.
  const receivers = [...students, ...guests].filter((student) => selected.has(student.id) && (!notes || reasonCourses(student).length > 0));
  const seen = new Set(visible.map((student) => student.id));
  const outside = receivers.filter((student) => !seen.has(student.id));
  /**
   * What {과목} and {진도율} talk about: the courses somebody was ticked for, whatever is filtered now. Ticked for all
   * of them: the ones a filter shows now. None when they are gone or done meanwhile: never other courses instead, the
   * review stops there.
   */
  const coursesFor = (student: Student) => {
    const { courses, condition: then } = selected.get(student.id) ?? ALL_COURSES;
    if (courses.length === 0 && narrowed && listedIds.has(student.id)) return coursesOf.get(student.id)!;
    return reasonCourses(student).filter((course) => courses.length === 0 || (courses.includes(course.id) && CONDITIONS[then].test(course)));
  };
  const isOutdated = (student: Student) => student.courses.length > 0 && coursesFor(student).length === 0;
  const busyReceivers = receivers.filter((student) => student.busy);
  const textOf = (student: Student) => {
    const own = edited[student.id];
    if (own !== undefined) return { text: own, open: [] as string[] };
    return fillFor(student, coursesFor(student));
  };
  const matchesOf = (student: Student, courses = coursesFor(student)) => manualMatches(forStudent(template, student.allCare), courses, today);
  const fillFor = (student: Student, courses: Course[]) => fillByHand(forStudent(template, student.allCare), tokenValues(student.name, matchesOf(student, courses), common), fills);
  /** The filter on now shows other courses of theirs than the text is about. */
  const isAboutOthers = (student: Student, text: string) => narrowed && listedIds.has(student.id) && edited[student.id] === undefined && fillFor(student, coursesOf.get(student.id)!).text !== text;
  /** The card lists these courses, but a text with a week or an exam is about one date (manualMatches). */
  const leftOut = (student: Student) => {
    const used = new Set(matchesOf(student).map(({ course }) => course.id));
    return group ? coursesFor(student).filter((course) => !used.has(course.id)).map((course) => course.lecture) : [];
  };
  const drafts = receivers.map((student) => ({ student, ...textOf(student) }));
  /** The {표시} without a value, and for how many: something can be typed for them, but nothing has to be. */
  const openTokens = new Map<string, number>();
  for (const token of drafts.length > 0 ? drafts.flatMap((draft) => draft.open) : fillByHand(template, SHOWN_VALUES, {}).open) openTokens.set(token, (openTokens.get(token) ?? 0) + 1);

  const matches = useMemo(() => friendsOfStudents(students, friendNames, payers), [students, friendNames, payers]);
  const unlinked = students.filter((student) => !student.kakaoName).length;

  const removeReceivers = (ids: number[]) => setSelected((current) => new Map([...current].filter(([id]) => !ids.includes(id))));
  const toggle = (student: Student) => (selected.has(student.id) ? removeReceivers([student.id]) : tick([student]));
  // "모두 선택" among everybody takes the students only: friends can be family, so they are ticked one by one or under
  // their own filter.
  const selectable = visible.filter((student) => picked || condition === "guest" || student.id > 0);
  const careable = receivers.filter((student) => student.id > 0 && student.veteran === null);
  const payerOfGuest = useMemo(() => new Map(guests.map((guest) => [guest.id, findPayer(guest.kakaoName!, payers)?.how ?? null])), [guests, payers]);
  const guestKind = (id: number) => {
    const how = payerOfGuest.get(id);
    return how === "sure" ? "sure" : how ? "other" : "none";
  };
  const allSelected = selectable.length > 0 && selectable.every((student) => selected.has(student.id));
  /** Whoever is not in this list, and friends ticked one by one, stay as they are either way. */
  const selectAll = () => (allSelected ? removeReceivers(selectable.map((student) => student.id)) : tick(selectable));

  const changeTemplate = async (text: string) => {
    if (ai.pending) return false; // the AI's text is about to take its place
    const count = Object.keys(edited).length;
    if (count > 0 && !(await ask({ title: "문구를 바꿀까요?", body: `${count}명에게 따로 고쳐 쓴 문구는 사라집니다.`, yes: "바꾸기" }))) return false;
    setEdited({});
    setTemplate(text);
    return true;
  };
  /** The text is one that can be had again: it may be replaced without asking. */
  const known = [DEFAULT_TEXT, "", ...aiTexts, ...Object.values(FIRST_TEXT), ...[...templates, ...savedTexts].map((item) => item.text)].includes(template);
  const boxes = template.split(MESSAGE_BREAK);
  const box = Math.min(activeBox, boxes.length - 1);
  const knownTexts = new Set(["", DEFAULT_TEXT, ...aiTexts, ...Object.values(FIRST_TEXT), ...[...templates, ...savedTexts].flatMap((item) => [item.text, ...item.text.split(MESSAGE_BREAK)])].map((text) => text.trim()));
  /** Into the box being written in; a text of several messages takes several boxes. */
  const loadText = async (text: string) => {
    if (!knownTexts.has(boxes[box].trim()) && !ai.pending && !(await ask({ title: boxes.length > 1 ? `${box + 1}번째 메시지를 바꿀까요?` : "문구를 바꿀까요?", body: "쓰고 있던 문구가 사라집니다. 남겨 두려면 먼저 ‘기타’에 저장해 주세요.", yes: "바꾸기" }))) return;
    if (await changeTemplate([...boxes.slice(0, box), ...text.split(MESSAGE_BREAK), ...boxes.slice(box + 1)].join(MESSAGE_BREAK))) setWritten(null);
  };
  const resetText = async () => {
    if ((!known || files.length > 0 || Object.keys(edited).length > 0) && !(await ask({ title: "문구를 처음으로 되돌릴까요?", body: "쓰고 있던 문구, 따로 고친 문구, 붙인 파일이 모두 사라집니다.", yes: "되돌리기" }))) return;
    setEdited({});
    setFills({});
    setFiles([]);
    setImageFirst(false);
    setWritten(null);
    setTemplate(reason ? FIRST_TEXT[reason] : DEFAULT_TEXT);
  };
  const keepText = async () => {
    const label = newLabel?.trim();
    if (!label) return;
    if (savedTexts.some((item) => item.label === label) && !(await ask({ title: `‘${label}’ 문구를 바꿀까요?`, body: "같은 이름으로 저장한 문구가 지금 문구로 바뀝니다.", yes: "바꾸기" }))) return;
    run(
      () => saveText(label, template),
      () => setNewLabel(null),
    );
  };
  /** A text changed by hand does not follow the mark: kept, it could tell the wrong person to skip the assignments. */
  const markAllCare = async (ids: number[], on: boolean) => {
    const own = template.includes(CARE_START) ? ids.filter((id) => edited[id] !== undefined) : [];
    if (own.length > 0 && !(await ask({ title: "따로 고친 문구를 되돌릴까요?", body: `${own.length}명에게 따로 고쳐 쓴 문구는 사라지고, 올케어반 표시에 맞는 문구로 바뀝니다.`, yes: "바꾸기" }))) return;
    run(
      () => setAllCare(ids, on),
      () => setEdited((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !own.includes(Number(id))))),
    );
  };
  const closeGroup = () => {
    setReason(null);
    setWritten(null);
    ai.setNotice(null);
    setFills({});
    // Written for those students; one changed by hand stays.
    if (aiTexts.includes(template) || Object.values(FIRST_TEXT).includes(template)) setTemplate(DEFAULT_TEXT);
    setSelected(new Map());
  };
  /** Shows everybody again; the ticks stay. */
  const closePicked = () => {
    setPicked(null);
    setToTick(new Set());
  };
  const filtered = query !== "" || semester !== "" || lecture !== "" || condition !== "all" || studentClass !== null || picked !== null;
  const clearFilters = () => {
    setQuery("");
    setSemester("");
    setLecture("");
    setCondition("all");
    setStudentClass(null);
  };
  /** Shows only these people, all of them checked, and nobody else is. */
  const openPicked = (groupId: number | null, title: string, names: string[]) => {
    if (reason) {
      closeGroup();
      setTemplate(DEFAULT_TEXT); // the text was about those students' courses
    }
    clearFilters();
    setEdited({});
    setFills({});
    setSelected(new Map());
    setPicked({ groupId, title, names: new Set(names), from: null });
    setToTick(new Set(names));
  };
  /** The group's people are ticked in addition to whoever is ticked already. The other filters stay and narrow them down. */
  const openFriendGroup = (next: (typeof friendGroups)[number]) => {
    setQuery("");
    setPicked({ groupId: next.id, title: next.name, names: new Set(next.names), from: null });
    setToTick(new Set(next.names));
  };
  usePick(async (pick) => {
    const own = Object.keys(edited).length > 0 || files.length > 0 || (reason !== null && !known);
    if (own && !(await ask({ title: "받는 사람을 바꿀까요?", body: "이 화면에서 따로 고친 문구와 붙여 둔 파일은 사라집니다.", yes: "바꾸기" }))) return;
    setFiles([]);
    openPicked(pick.groupId, pick.title, pick.friends.map((friend) => (friend.studentId && students.some((student) => student.id === friend.studentId) ? studentKey(friend.studentId) : friend.name)));
  });
  /** Shows a reason's students with everybody checked who can get a message and gets or got none today. */
  const openGroup = async (next: Group) => {
    if (next.reason === reason) return closeGroup();
    if ((!known || Object.keys(edited).length > 0) && !(await ask({ title: "문구를 바꿀까요?", body: "쓰고 있던 문구가 사라지고, 이 학생들에게 맞는 문구로 바뀝니다.", yes: "바꾸기" }))) return;
    const ids = new Set(next.students.map((student) => student.id));
    clearFilters();
    setPicked(null);
    setToTick(new Set());
    setReason(next.reason);
    setSelected(new Map(students.filter((student) => ids.has(student.id) && student.kakaoName && !student.busy).map((student) => [student.id, ALL_COURSES])));
    setEdited({});
    setFills({});
    setWritten(null);
    ai.setNotice(null);
    setTemplate(FIRST_TEXT[next.reason]);
  };
  const draft = async (wish: Wish) => {
    if (!reason) return;
    const count = Object.keys(edited).length;
    if (count > 0 && !(await ask({ title: "문구를 바꿀까요?", body: `${count}명에게 따로 고쳐 쓴 문구는 사라집니다.`, yes: "바꾸기" }))) return;
    ai.setNotice(null);
    ai.run(async () => {
      const result = await draftText(reason, wish, boxes[box]);
      if (result.ok) setArrivedText({ reason, box, text: result.text, before: template });
      return result;
    });
  };
  const saveName = () => {
    if (!editing) return;
    run(
      () => linkStudents([{ studentId: editing.id, kakaoName: editing.name }]),
      () => setEditing(null),
    );
  };

  // Friends are called by their KakaoTalk name, which can hold more than a name.
  const isOdd = (student: Student, text: string) => edited[student.id] === undefined && template.includes("{이름}") && ((student.id < 0 && oddName(student.name)) || /(씨|님)\s?님/.test(text));
  /** For a student without a KakaoTalk name: the friends called the same who are nobody else's. */
  const namesakes = useMemo(() => {
    const linked = new Set(students.flatMap((student) => (student.kakaoName ? [student.kakaoName] : [])));
    return new Map(
      students
        .filter((student) => !student.kakaoName)
        .map((student) => [student.id, [...friendSet].filter((name) => !linked.has(name) && isCalled(name, student.name))]),
    );
  }, [students, friendSet]);
  /** Everybody with what they are about to get, for the look before sending. Those to look at come first. */
  const reviewItems = (): ReviewItem[] => {
    const items = drafts.map(({ student, text }): ReviewItem => {
      const messages = splitMessages(text);
      const candidates = namesakes.get(student.id) ?? [];
      const byName = !student.kakaoName;
      const doubt = byName
        ? (student.doubt ?? (receivers.some((other) => other.id !== student.id && isCalled(other.kakaoName ?? other.name, student.name)) ? "이름이 같은 사람을 함께 골라 같은 카톡방에 두 번 갈 수 있어요. 카톡 이름을 넣어 주세요." : null))
        : null;
      const left = [...new Set(text.match(/\{[^{}\n]*\}/g) ?? [])];
      const blank = blankLeft(text);
      const word = dayWordProblem(template, text, matchesOf(student), today);
      const out = leftOut(student);
      return {
        id: student.id,
        name: student.name,
        kakaoName: student.kakaoName,
        text,
        edited: edited[student.id] !== undefined,
        candidates,
        stop: doubt ?? (isOutdated(student) ? "고를 때의 과목이나 조건에 더는 맞지 않아요. 빼거나, 닫고 다시 골라 주세요." : null) ?? (messages.length === 0 && files.length === 0 ? "보낼 문구가 비어 있어요." : messagesProblem(messages)),
        warnings: [
          byName && !doubt && (candidates.length === 0 ? "카톡에서 학생 이름으로 찾아 보내요. 불러온 카톡 친구 중에는 이 이름이 없어요. 카톡 친구가 아니면 보낼 수 없어요." : candidates.length === 1 ? "카톡에서 학생 이름으로 찾아 보내요. 아래 친구가 맞으면 눌러 주세요." : `이름이 같은 카톡 친구가 ${candidates.length}명이라 그대로는 보내지지 않아요. 맞는 친구를 눌러 주세요.`),
          student.busy && `${student.busy}: 오늘 두 번째 카톡일 수 있어요.`,
          left.length > 0 && `${left.join(" ")} 표시가 글자 그대로 가요.`,
          blank && `‘${blank}’처럼 아직 채우지 않은 자리가 있어요.`,
          word && `‘${word}’라고 적혀 있는데 시험이나 수업 날짜와 맞지 않아요.`,
          out.length > 0 && `날짜가 달라 이 문구에 없는 과목: ${out.join(", ")}`,
          isAboutOthers(student, text) && `지금 켜 둔 필터의 과목이 아니라, 고를 때의 과목으로 가요: ${coursesFor(student).map((course) => course.lecture).join(", ")}`,
          isOdd(student, text) && `부르는 이름이 어색할 수 있어요: ${student.name}님`,
        ].filter((warning): warning is string => Boolean(warning)),
      };
    });
    const weight = (item: ReviewItem) => (item.stop ? 0 : item.warnings.length > 0 ? 1 : 2);
    // Only when it opens: somebody must not jump away while their text is being changed.
    return reviewOrder ? items.sort((a, b) => (reviewOrder.get(a.id) ?? 0) - (reviewOrder.get(b.id) ?? 0)) : items.sort((a, b) => weight(a) - weight(b));
  };
  const items = reviewing ? reviewItems() : [];
  const openReview = () => {
    setNotice(null);
    setReviewOrder(new Map(reviewItems().map((item, index) => [item.id, index])));
    setReviewing(true);
  };
  const closeReview = () => {
    setReviewing(false);
    setReviewOrder(null);
  };
  const revert = (id: number) => setEdited((current) => Object.fromEntries(Object.entries(current).filter(([key]) => Number(key) !== id)));

  const send = () => {
    const form = new FormData();
    form.set("people", JSON.stringify(items.filter((item) => !item.stop).map(({ id, text }) => ({ studentId: id, text }))));
    if (imageFirst) form.set("imageFirst", "on");
    files.forEach((file) => form.append("files", file));
    run(
      () => createStudentJob(form),
      (result) => {
        markSent();
        // This page stays alive in the background: left selected, the same people could be messaged again by mistake.
        closeReview();
        closeGroup();
        closePicked();
        setSelected(new Map());
        setEdited({});
        setFills({});
        setFiles([]);
        if (result.id) markReviewed(result.id); // looked over just now: not asked a second time
        router.push(`/jobs?send=${result.id}`);
      },
    );
  };
  const problem =
    drafts.length === 0
      ? "왼쪽에서 받는 사람을 골라 주세요."
      : files.length === 0 && drafts.every((draft) => splitMessages(draft.text).length === 0)
        ? "문구나 파일을 넣어 주세요."
        : attachmentsProblem(files);
  const previewed = drafts[Math.min(previewAt, drafts.length - 1)];

  return (
    <div>
      {sheet}
      {reviewing && (
        <ReviewSheet
          items={items}
          files={files}
          imageFirst={imageFirst}
          action={action}
          onEdit={(id, text) => setEdited((current) => ({ ...current, [id]: text }))}
          onRevert={revert}
          onRemove={removeReceivers}
          onLink={(id, kakaoName) => run(() => linkStudents([{ studentId: id, kakaoName }]))}
          onSend={send}
          onClose={closeReview}
        />
      )}
      {history !== null && <HistorySheet name={history.kakaoName ?? history.name} studentId={history.id > 0 ? history.id : undefined} onClose={() => setHistory(null)} />}
      <header className="mb-5 flex flex-wrap items-end gap-2">
        <div className="mr-auto">
          <h1 className="text-[26px] leading-tight font-bold">누구에게 보낼까요?</h1>
          <p className="mt-1.5 text-[15px] text-muted" suppressHydrationWarning>
            {manager} 담당 학생 {students.length}명{guests.length > 0 && ` · 그 밖의 카톡 친구 ${guests.length}명`} · {new Date(syncedAt).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })} 기준
          </p>
        </div>
        <button type="button" className="btn bg-surface" disabled={pending} onClick={() => run(reloadStudents)}>
          새로고침
        </button>
      </header>
      <NoticeBar notice={notice} onClose={() => setNotice(null)} />
      {listProblem && <p className="mb-4 rounded-2xl bg-danger-soft px-5 py-4 text-[15px] text-danger">{listProblem}. 그동안 자동발송은 멈춥니다.</p>}

      <section className="mb-4" aria-label="오늘 챙길 학생">
        <h2 className="mb-2.5 text-lg font-bold">오늘 챙길 학생</h2>
        {stale && <p className="mb-2.5 text-sm text-warn">학생 정보가 오래되어 지금과 다를 수 있어요. 보내기 전에 새로고침해 주세요.</p>}
        {groups.length === 0 ? (
          <p className="card px-5 py-4 text-[15px] text-muted">오늘은 따로 챙길 학생이 없어요.</p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {groups.map((item) => (
              <li key={item.reason}>
                <button
                  type="button"
                  className="card flex h-full w-full items-center gap-3 p-4 text-left transition hover:bg-fill aria-pressed:outline-2 aria-pressed:outline-accent disabled:opacity-60"
                  aria-pressed={reason === item.reason}
                  disabled={pending}
                  onClick={() => openGroup(item)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-base font-bold">{item.title}</span>
                    <span className="mt-0.5 block text-sm text-muted">{item.hint}</span>
                  </span>
                  <span className={`tag text-sm font-bold ${REASON_STYLE[item.reason]}`}>{item.students.length}명</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <section className="card p-5" aria-label="학생 고르기">
          {group && (
            <div className="mb-3 flex items-center gap-2">
              <p className="mr-auto text-[17px] font-bold">
                {group.title} <span className="text-accent">{group.students.length}명</span>
              </p>
              <button type="button" className="btn px-3 py-1.5 text-sm" disabled={pending} onClick={closeGroup}>
                모든 학생 보기
              </button>
            </div>
          )}
          {picked && (
            <div className="mb-3">
              <p className="truncate text-[17px] font-bold">
                {friendGroups.find((item) => item.id === picked.groupId)?.name ?? picked.title} <span className="text-accent">{picked.names.size}명</span>
              </p>
              {toTick.size > 0 && <p className="mt-1.5 text-sm text-danger">{toTick.size}명은 카톡 친구 목록에 없어서 빠졌어요.</p>}
            </div>
          )}
          <div className="flex gap-2">
            <input className="input" type="search" placeholder="이름이나 아이디로 찾기" aria-label="학생 찾기" value={query} onChange={(event) => setQuery(event.target.value)} />
            <button
              type="button"
              className="btn shrink-0"
              disabled={pending || !filtered}
              onClick={() => {
                clearFilters();
                closePicked();
              }}
            >
              필터 초기화
            </button>
          </div>
          <div className={`mt-2 grid gap-2 ${friendGroups.length > 0 && !group ? "grid-cols-3" : "grid-cols-2"}`}>
            {friendGroups.length > 0 && !group && (
              <select
                className="input"
                aria-label="그룹"
                disabled={pending}
                value={picked ? (picked.groupId ?? "picked") : ""}
                onChange={(event) => {
                  const next = friendGroups.find((item) => String(item.id) === event.target.value);
                  if (next) openFriendGroup(next);
                  else closePicked();
                }}
              >
                <option value="">모든 그룹</option>
                {picked && !friendGroups.some((item) => item.id === picked.groupId) && <option value={picked.groupId ?? "picked"}>{picked.title}</option>}
                {friendGroups.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} ({new Set(item.names).size}명)
                  </option>
                ))}
              </select>
            )}
            <select
              className="input"
              aria-label="개강반"
              value={semester}
              onChange={(event) => {
                setSemester(event.target.value);
                setLecture("");
              }}
            >
              <option value="">모든 개강반</option>
              {semesters.map(({ id, name, start }) => (
                <option key={id} value={id}>
                  {shortDay(start)} 개강반 · {name}
                </option>
              ))}
            </select>
            <select className="input" aria-label="과목" value={lecture} onChange={(event) => setLecture(event.target.value)}>
              <option value="">모든 과목</option>
              {lectures.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="반">
            {(Object.keys(CLASSES) as StudentClass[]).map((key) => (
              <button key={key} type="button" className="chip" aria-pressed={studentClass === key} onClick={() => setStudentClass(studentClass === key ? null : key)}>
                {CLASSES[key].label} {students.filter(CLASSES[key].test).length}명
              </button>
            ))}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label="조건">
            {Object.entries(CONDITIONS).map(([key, { label }]) => (
              <button key={key} type="button" className="chip" aria-pressed={condition === key} onClick={() => setCondition(key as Condition)}>
                {label}
              </button>
            ))}
          </div>

          {unlinked > 0 && !picked && (
            <div className="mt-4 rounded-2xl bg-warn-soft px-4 py-3.5 text-[15px] text-warn">
              <p className="font-medium">{unlinked}명은 카톡 이름이 아직 없어요</p>
              <p className="mt-0.5 text-sm">그대로 골라도 돼요. 카톡에서 학생 이름으로 찾아 보내요. 연결해 두면 더 확실해요.</p>
              {matches.length > 0 ? (
                <>
                  {[true, false].map((sure) => {
                    const names = matches.filter((match) => match.sure === sure).map((match) => match.kakaoName);
                    return (
                      names.length > 0 && (
                        <p key={String(sure)} className="mt-1 max-h-20 overflow-y-auto text-sm">
                          {sure ? "이름과 전화 뒷자리가 같은 카톡 친구" : "이름만 같은 카톡 친구(본인이 맞는지 봐 주세요)"}: {names.join(", ")}
                        </p>
                      )
                    );
                  })}
                  <button
                    type="button"
                    className="btn mt-2.5 bg-surface"
                    disabled={pending}
                    onClick={() => run(() => linkStudents(matches.map(({ id, kakaoName }) => ({ studentId: id, kakaoName }))))}
                  >
                    {matches.length}명 연결하기
                  </button>
                </>
              ) : friendNames.length === 0 ? (
                <Link href="/friends/import" className="btn mt-2.5 bg-surface">
                  카톡 친구 불러오기
                </Link>
              ) : (
                <p className="mt-1 text-sm">학생 옆의 ‘카톡 이름 넣기’를 눌러 주세요.</p>
              )}
            </div>
          )}

          <div className="mt-4 flex min-h-11 items-center gap-3 px-2">
          <label className="flex cursor-pointer items-center gap-3 text-[15px] font-medium">
            <input
              type="checkbox"
              className="check"
              disabled={selectable.length === 0}
              checked={allSelected}
              onChange={selectAll}
            />
            {condition === "all" && guests.length > 0 && !group && !picked ? "학생 모두 선택" : "모두 선택"}
          </label>
            {receivers.length > 0 && (
              <button type="button" className="ml-auto text-sm text-muted underline-offset-2 hover:underline" onClick={() => setSelected(new Map())}>
                선택 해제
              </button>
            )}
            <span className={`text-sm text-muted ${receivers.length > 0 ? "" : "ml-auto"}`}>
              {visible.length}명 중 <strong className="text-accent">{receivers.length - outside.length}명</strong>
              {outside.length > 0 && ` · 모두 ${receivers.length}명 고름`}
            </span>
          </div>
          <PickedOutside people={outside.map((student) => ({ id: student.id, name: student.id > 0 ? student.name : student.kakaoName! }))} onRemove={removeReceivers} />
          {busyReceivers.length > 0 && (
            <p className="mb-2 flex flex-wrap items-center gap-2 px-2 text-sm text-warn">
              고른 사람 중 오늘 이미 보냈거나 보낼 사람이 {busyReceivers.length}명 있어요.
              <button type="button" className="font-medium underline underline-offset-2" onClick={() => removeReceivers(busyReceivers.map((student) => student.id))}>
                빼기
              </button>
            </p>
          )}
          {careable.length > 0 && (
            <div className="mb-1 flex flex-wrap items-center gap-2 px-2 text-sm">
              <span className="mr-auto text-muted">고른 {careable.length === receivers.length ? "" : "학생 "}{careable.length}명을</span>
              <button type="button" className="btn px-3 py-1.5 text-sm" disabled={pending} onClick={() => markAllCare(careable.map((student) => student.id), true)}>
                올케어반으로 표시
              </button>
              <button type="button" className="btn px-3 py-1.5 text-sm" disabled={pending} onClick={() => markAllCare(careable.map((student) => student.id), false)}>
                올케어반 해제
              </button>
            </div>
          )}
          <ul className="max-h-[calc(100vh-22rem)] min-h-96 overflow-y-auto">
            {visible.some((student) => student.id > 0) && (
              <li className={`${COLUMNS} sticky top-0 z-10 border-b border-border bg-surface py-2 pr-2 pl-10 text-xs font-medium text-muted`} aria-hidden>
                <span>과목</span>
                <span className="text-right">진도</span>
                <span className="text-center">중간</span>
                <span className="text-center">기말</span>
              </li>
            )}
            {visible.map((student) => {
              const checked = selected.has(student.id);
              const courses = coursesOf.get(student.id)!;
              const boxId = `student-${student.id}`;
              const isOpen = opened === student.id;
              return (
                <li key={student.id} className={`border-b border-border px-2 py-3 last:border-0 ${checked ? "bg-accent-soft" : "hover:bg-fill"}`}>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                      <input id={boxId} type="checkbox" className="check" checked={checked} onChange={() => toggle(student)} />
                      <span className="min-w-0 truncate text-base font-bold">{student.id > 0 ? student.name : student.kakaoName}</span>
                      {courses.length > 0 && (
                        <span className="shrink-0 text-sm text-body">
                          {[...new Set(courses.map((course) => course.semester.start))].sort().map(shortDay).join("·")} 개강반 · <strong>{student.courses.length}과목</strong>
                        </span>
                      )}
                    </label>
                    {student.busy && <span className="tag bg-fill-strong text-body">{student.busy}</span>}
                    {student.veteran && <span className="tag bg-warn-soft text-warn">보훈특별반</span>}
                    {student.veteran === null && student.allCare && <span className="tag bg-accent-soft text-accent">올케어반</span>}
                    {student.autoOff && <span className="tag bg-fill-strong text-body">자동발송 끔</span>}
                    {student.id < 0 && <span className="tag bg-fill-strong text-body">{{ sure: "SD 결제 학생", none: "SD 회원 아님", other: "확인 필요" }[guestKind(student.id)]}</span>}
                    {!student.kakaoName && (
                      <button type="button" className="tag bg-warn-soft text-warn" onClick={() => setEditing({ id: student.id, name: student.name })}>
                        카톡 이름 넣기
                      </button>
                    )}
                    <button type="button" className="shrink-0 text-xs text-muted underline-offset-2 hover:underline" aria-expanded={isOpen} aria-label={`${student.name} 자세히`} onClick={() => setOpened(isOpen ? null : student.id)}>
                      {isOpen ? "접기" : "자세히"}
                    </button>
                  </div>
                  {courses.length > 0 && (
                    <label htmlFor={boxId} className="mt-1.5 block cursor-pointer space-y-1 pl-8">
                      {courses.map((course) => {
                        const note = student.weekNotes[course.id];
                        return (
                          <span key={course.id} className="block text-sm">
                            <span className={`${COLUMNS} items-baseline`}>
                              <span className="truncate" title={course.lecture}>
                                <strong className="font-bold">{course.lecture}</strong>
                                {course.status !== "004002" && <span className="text-xs text-muted"> {course.statusName}</span>}
                              </span>
                              <span className="text-right tabular-nums">{course.progress === null ? "-" : `${Math.round(course.progress)}%`}</span>
                              <span className="text-center text-xs whitespace-nowrap tabular-nums">
                                <span className="sr-only">중간 </span>
                                <Exam taken={course.midTaken} dates={note?.midDates} end={course.semester.midEnd} today={today} />
                              </span>
                              <span className="text-center text-xs whitespace-nowrap tabular-nums">
                                <span className="sr-only">기말 </span>
                                <Exam taken={course.finalTaken} dates={note?.finalDates} end={course.semester.finalEnd} today={today} />
                              </span>
                            </span>
                            {(note?.missed.length > 0 || notes?.get(student.id)?.[course.id]) && (
                              <span className="block text-xs">
                                {note?.missed.length > 0 && <span className="text-warn">미수강 {note.missed.join("·")}주차</span>}
                                {notes?.get(student.id)?.[course.id] && <strong className="font-medium text-accent">{note?.missed.length > 0 && " · "}{notes.get(student.id)![course.id]}</strong>}
                              </span>
                            )}
                          </span>
                        );
                      })}
                    </label>
                  )}
                  {isOpen && (
                    <div className="mt-2 ml-8 rounded-2xl bg-fill p-3 text-sm text-body">
                      {student.id < 0 && (
                        <p>{{ sure: "SD에서 결제한 학생인데 지금 듣는 과목과 이어지지 않았어요.", none: "과목이나 시험 정보가 없는 카톡 친구예요.", other: "SD에 이름이 비슷한 학생이 있어요. 같은 사람인지 봐 주세요." }[guestKind(student.id)]}</p>
                      )}
                      {student.id > 0 && (
                        <p>
                          아이디 {student.loginId}
                          {student.kakaoName && ` · 카톡 이름 ${student.kakaoName}`}
                          {student.veteran !== null && (student.veteran ? " · 보훈특별반(올케어반 아님)" : " · 올케어반")}
                        </p>
                      )}
                      {[...new Map(courses.map((course) => [course.semester.id, course])).values()].map((course) => {
                        const note = student.weekNotes[course.id];
                        const when = (num: number | null | undefined, dates: string | null | undefined) => [num ? `${num}주차` : "", dates ?? ""].filter(Boolean).join(" ") || "미정";
                        return (
                          <p key={course.semester.id} className="mt-0.5 text-muted">
                            {course.semester.name} · 중간 {when(note?.midWeek, note?.midDates)} · 기말 {when(note?.finalWeek, note?.finalDates)}
                          </p>
                        );
                      })}
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <button type="button" className="btn bg-surface px-3 py-1.5 text-sm" onClick={() => setHistory(student)}>
                          보낸 내역
                        </button>
                        {student.id > 0 && (
                          <>
                            <button type="button" className="btn bg-surface px-3 py-1.5 text-sm" onClick={() => setEditing({ id: student.id, name: student.kakaoName ?? student.name })}>
                              카톡 이름 바꾸기
                            </button>
                            {student.veteran === null && (
                              <button type="button" className="btn bg-surface px-3 py-1.5 text-sm" disabled={pending} onClick={() => markAllCare([student.id], !student.allCare)}>
                                {student.allCare ? "올케어반 해제" : "올케어반으로 표시"}
                              </button>
                            )}
                            <button type="button" className="btn bg-surface px-3 py-1.5 text-sm" disabled={pending} onClick={() => run(() => setAutoOff(student.id, !student.autoOff))}>
                              {student.autoOff ? "자동발송 켜기" : "자동발송 끄기"}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  )}
                  {editing?.id === student.id && (
                    <form
                      className="mt-2 flex gap-2 pl-8"
                      onSubmit={(event) => {
                        event.preventDefault();
                        saveName();
                      }}
                    >
                      <input
                        className="input border-border bg-surface"
                        aria-label={`${student.name} 카톡 이름`}
                        placeholder="카톡 친구 목록에 보이는 이름"
                        list="kakao-friends"
                        autoFocus
                        value={editing.name}
                        onChange={(event) => setEditing({ id: student.id, name: event.target.value })}
                        onKeyDown={(event) => event.key === "Escape" && setEditing(null)}
                      />
                      <button type="submit" className="btn btn-primary" disabled={pending}>
                        저장
                      </button>
                    </form>
                  )}
                </li>
              );
            })}
            {visible.length === 0 && <li className="py-14 text-center text-[15px] text-muted">{condition === "guest" && guests.length === 0 ? "SD 회원이 아닌 카톡 친구가 아직 없어요. ‘카톡 친구’에서 불러오거나 추가하면 여기에 보여요." : "조건에 맞는 사람이 없어요."}</li>}
          </ul>
          <datalist id="kakao-friends">
            {[...new Set(friendNames)].map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </section>

        <section className="card p-5 lg:sticky lg:top-6" aria-label="카톡 쓰기">
          <div className="mb-2 flex items-center">
            <p className="mr-auto text-[15px] font-bold">문구 불러오기</p>
            <button type="button" className="btn px-3 py-1.5 text-sm" disabled={pending || (template === (reason ? FIRST_TEXT[reason] : DEFAULT_TEXT) && files.length === 0 && Object.keys(edited).length === 0)} onClick={resetText}>
              문구 초기화
            </button>
          </div>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {templates.map((item) => (
              <button key={item.label} type="button" className="chip" onClick={() => loadText(item.text)}>
                {item.label}
              </button>
            ))}
          </div>
          <div className="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="기타 문구">
            <span className="mr-1 text-sm text-muted">기타</span>
            {savedTexts.map((item) => (
              <span key={item.id} className="inline-flex items-center rounded-full bg-fill">
                <button type="button" className="chip pr-2" onClick={() => loadText(item.text)}>
                  {item.label}
                  {splitMessages(item.text).length > 1 && ` (${splitMessages(item.text).length}개)`}
                </button>
                <button
                  type="button"
                  className="px-2.5 py-1.5 text-sm text-muted hover:text-danger"
                  aria-label={`${item.label} 문구 지우기`}
                  disabled={pending}
                  onClick={async () => (await ask({ title: `‘${item.label}’ 문구를 지울까요?`, yes: "지우기" })) && run(() => deleteText(item.id))}
                >
                  ×
                </button>
              </span>
            ))}
            {newLabel === null ? (
              <button type="button" className="chip" disabled={pending || !template.trim()} onClick={() => setNewLabel("")}>
                + 지금 문구 저장
              </button>
            ) : (
              <form
                className="flex w-full gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  keepText();
                }}
              >
                <input className="input" aria-label="문구 이름" placeholder="문구 이름 (예: 상담 안내)" maxLength={20} autoFocus value={newLabel} onChange={(event) => setNewLabel(event.target.value)} onKeyDown={(event) => event.key === "Escape" && setNewLabel(null)} />
                <button type="submit" className="btn btn-primary shrink-0" disabled={pending || !newLabel.trim()}>
                  저장
                </button>
                <button type="button" className="btn shrink-0" onClick={() => setNewLabel(null)}>
                  취소
                </button>
              </form>
            )}
          </div>
          {group && (
            <div className="mb-3 rounded-2xl bg-accent-soft p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                {written && boxes[box].trim() ? (
                  Object.entries(WISH_LABELS).map(([wish, label]) => (
                    <button key={wish} type="button" className="btn bg-surface" disabled={pending} onClick={() => draft(wish as Wish)}>
                      {label}
                    </button>
                  ))
                ) : (
                  <button type="button" className="btn btn-primary" disabled={pending} onClick={() => draft("new")}>
                    AI로 문구 쓰기
                  </button>
                )}
                {written && !ai.pending && (
                  <button
                    type="button"
                    className="ml-auto text-sm text-muted underline-offset-2 hover:underline"
                    disabled={pending}
                    onClick={async () => {
                      if (template !== written.text && !(await ask({ title: "이전 문구로 돌아갈까요?", body: "AI 문구에서 직접 고친 내용은 사라집니다.", yes: "돌아가기" }))) return;
                      if (await changeTemplate(written.before)) setWritten(null);
                    }}
                  >
                    이전 문구로
                  </button>
                )}
              </div>
              <p className={`mt-2 text-sm ${ai.notice ? "text-danger" : "text-body"}`} role="status">
                {ai.notice ? ai.notice.text : ai.pending ? "AI가 쓰고 있어요. 보통 10초 안에 끝나요." : "AI는 학생 이름이나 번호를 받지 않아요. 이름과 과목은 이 PC에서 채워요. 보내기 전에 꼭 읽어 주세요."}
              </p>
            </div>
          )}
          <MessagesField value={template} onChange={changeTemplate} active={box} onActive={setActiveBox} readOnly={ai.pending} />
          {openTokens.size > 0 && (
            <div className="mt-3 rounded-2xl bg-warn-soft p-3.5">
              <p className="text-[15px] font-bold text-warn">자동으로 못 채운 칸이 있어요</p>
              <p className="mt-0.5 text-sm text-warn">넣을 말을 적거나 문구에서 빼 주세요. 그냥 두면 글자 그대로 가요.</p>
              <ul className="mt-2.5 space-y-2">
                {[...openTokens].map(([token, count]) => (
                  <li key={token} className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-bold">{token}</span>
                    <span className="text-sm text-muted">{drafts.length === 0 || count === drafts.length ? "모두에게" : `정보가 없는 ${count}명에게`}</span>
                    <input className="input min-w-40 flex-1 bg-surface py-2" aria-label={`${token} 대신 넣을 말`} placeholder="대신 넣을 말" maxLength={200} value={fills[token] ?? ""} onChange={(event) => setFills({ ...fills, [token]: event.target.value })} />
                    <button type="button" className="btn bg-surface" disabled={ai.pending} onClick={() => changeTemplate(template.replaceAll(token, ""))}>
                      문구에서 빼기
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="mt-4">
            <p className="mb-2 text-[15px] font-bold">사진·파일</p>
            <AttachmentsField files={files} onChange={setFiles} />
            {files.length > 0 && (
              <label className="mt-3 flex items-center gap-3 text-[15px]">
                <input type="checkbox" className="check" checked={imageFirst} onChange={(event) => setImageFirst(event.target.checked)} />
                문구보다 먼저 보내기
              </label>
            )}
          </div>

          <div className="mt-5 mb-2 flex items-center gap-1.5">
            <p className="mr-auto min-w-0 truncate text-[15px] font-bold">{previewed ? `${previewed.student.name}님은 이렇게 받아요` : "이렇게 보내요"}</p>
            {drafts.length > 1 && (
              <>
                <button type="button" className="btn min-h-8 px-3 py-1 text-sm" aria-label="앞 사람 보기" disabled={previewAt <= 0} onClick={() => setPreviewAt(Math.min(previewAt, drafts.length - 1) - 1)}>
                  ◀
                </button>
                <span className="text-sm text-muted tabular-nums">
                  {Math.min(previewAt, drafts.length - 1) + 1} / {drafts.length}
                </span>
                <button type="button" className="btn min-h-8 px-3 py-1 text-sm" aria-label="다음 사람 보기" disabled={previewAt >= drafts.length - 1} onClick={() => setPreviewAt(previewAt + 1)}>
                  ▶
                </button>
              </>
            )}
          </div>
          <div className="flex max-h-80 min-h-28 flex-col items-end gap-1.5 overflow-y-auto rounded-2xl bg-chat p-4">
            {previewed ? (
              <>
                {imageFirst && files.length > 0 && <p className="rounded-xl bg-surface px-3 py-1.5 text-sm">사진·파일 {files.length}개</p>}
                {splitMessages(previewed.text).map((message, index) => (
                  <p key={index} className="max-w-[90%] rounded-2xl rounded-tr-md bg-kakao px-3.5 py-2.5 text-[15px] leading-relaxed break-words whitespace-pre-wrap text-kakao-ink">
                    {message}
                  </p>
                ))}
                {!imageFirst && files.length > 0 && <p className="rounded-xl bg-surface px-3 py-1.5 text-sm">사진·파일 {files.length}개</p>}
                {splitMessages(previewed.text).length === 0 && files.length === 0 && <p className="m-auto text-sm text-[#3b4a57]">이 사람에게 갈 문구가 없어요.</p>}
              </>
            ) : (
              <p className="m-auto text-sm text-[#3b4a57]">사람을 고르면 받는 모습 그대로 보여드려요.</p>
            )}
          </div>

          <button type="button" className="btn btn-primary btn-big mt-4" disabled={pending || problem !== null} onClick={openReview}>
            {drafts.length > 0 ? `${drafts.length}명에게 보낼 내용 검토하기` : "보낼 내용 검토하기"}
          </button>
          <p className="mt-2.5 text-center text-sm text-muted">{problem ?? "아직 보내지 않아요. 한 명씩 살펴보고 고친 뒤에 보내요."}</p>
        </section>
      </div>
    </div>
  );
}
