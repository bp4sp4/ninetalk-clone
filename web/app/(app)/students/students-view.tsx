"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { AttachmentsField } from "@/components/attachments-field";
import { useConfirm } from "@/components/confirm-sheet";
import { FilterMenu } from "@/components/filter-menu";
import { HistorySheet } from "@/components/history-sheet";
import { NoticeBar } from "@/components/notice-bar";
import { PickedOutside } from "@/components/picked-outside";
import { useAction } from "@/components/use-action";
import { deleteText, saveText } from "@/lib/actions";
import { savePhone } from "@/lib/auto-actions";
import { absentTextId, fillVia, isAbsentText, VIA_TOKEN, type Absent, type OfficeText } from "@/lib/leads";
import { syncLeads } from "@/lib/office-actions";
import { attachmentsProblem, inSendOrder, isImageType, OLD_MAX_ATTACHMENTS } from "@/lib/attachments";
import { blankLeft, CARE_START, dayWordProblem, fillByHand, forStudent, manualMatches, TOKENS, tokenValues } from "@/lib/auto/rules";
import { MESSAGE_BREAK, messagesProblem, splitMessages } from "@/lib/message";
import { markReviewed, markSent, putLook, useMenuOpen, usePick } from "@/lib/pick";
import { findPayer, friendsOfStudents, isCalled, oddName, type Payer } from "@/lib/payers";
import type { SavedText } from "@/lib/data";
import type { Course } from "@/lib/sd/types";
import type { Wish } from "@/lib/office";
import { createStudentJob, draftText, linkStudents, reloadStudents, setAllCare, setAutoOff } from "@/lib/student-actions";
import { CONDITIONS, conditionsOf, meets, type Condition } from "@/lib/student-filter";
import { FIRST_TEXT, type Group, type Reason } from "@/lib/today";
import { MessagesField } from "./messages-field";
import { ReviewSheet, type ReviewItem } from "./review-sheet";

export type Student = { id: number; loginId: string; name: string; kakaoName: string | null;
  /** Why they must not be looked up in KakaoTalk by name (nameDoubts), while there is no KakaoTalk name. */
  doubt: string | null;
 autoOff: boolean; allCare: boolean; /** Got a 보훈 coupon on the SD site: not in 올케어반; null: it does not say, 올케어반 is marked by hand. */ veteran: boolean | null; /** course id -> its exam weeks and the weeks not attended so far. */ weekNotes: Record<number, { midWeek: number | null; midDates: string | null; finalWeek: number | null; finalDates: string | null; missed: number[] }>; /** Why not to write today without a look, e.g. "오늘 보냄". */ busy: string | null; courses: Course[] };

const PROGRESS = conditionsOf("progress").map((value) => ({ value, label: `진도 ${CONDITIONS[value].label}` }));
const EXAMS = conditionsOf("exam").map((value) => ({ value, label: CONDITIONS[value].label }));
/** What somebody was ticked for: the courses a filter showed then (none: all of them), and its conditions. friend: the KakaoTalk name of a friend who is no student. */
type Tick = { courses: number[]; conditions: Condition[]; friend?: string };
const ALL_COURSES: Tick = { courses: [], conditions: [] };

/** Which class a student is in: 보훈 on the SD site, or 올케어반. */
const CLASSES = {
  veteran: { label: "보훈특별반", test: (student: Student) => student.veteran === true },
  care: { label: "올케어반", test: (student: Student) => student.allCare },
} as const;
type StudentClass = keyof typeof CLASSES;
const CLASS_OPTIONS = (Object.keys(CLASSES) as StudentClass[]).map((value) => ({ value, label: CLASSES[value].label }));

const ROUNDS = [1, 2, 3] as const;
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

/** What the text can say about a friend who is no student. */
const FRIEND_TOKENS = ["{이름}", VIA_TOKEN, "{담당자}", "{담당자번호}"] as const;
/** Never sent as it stands: whoever gets it could not tell who writes. */
const isSender = (token: string) => token === "{담당자}" || token === "{담당자번호}";
/** While nobody is chosen: only a {표시} the program does not know is worth asking about. */
const SHOWN_VALUES = Object.fromEntries(TOKENS.map((token) => [token, token]));
const DEFAULT_TEXT = "{이름}님, 안녕하세요. 한평생교육원입니다.\n";

/** The saved text (내 문구) a photo or file came from. withText: it belongs to that text, and goes when the text goes. */
const savedFrom = new WeakMap<File, { id: number; withText: boolean }>();
async function savedFile(file: SavedText["files"][number], saved: SavedText): Promise<File> {
  const response = await fetch(`/api/saved-file?id=${file.id}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`${response.status}`);
  const loaded = new File([await response.arrayBuffer()], file.name, { type: file.mime });
  savedFrom.set(loaded, { id: saved.id, withText: saved.text !== "" });
  return loaded;
}
/** "메시지 2개 · 사진 3장": what is in a saved text besides one message. */
function partsOf({ text, files }: SavedText) {
  const messages = splitMessages(text).length;
  const photos = files.filter((file) => isImageType(file.mime)).length;
  return [messages > 1 && `메시지 ${messages}개`, photos > 0 && `사진 ${photos}장`, files.length > photos && `파일 ${files.length - photos}개`].filter(Boolean).join(" · ");
}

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
  officeTexts,
  vias,
  absent,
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
  /** Texts the office keeps for all staff: for anybody, not only students. */
  officeTexts: OfficeText[];
  /** KakaoTalk name -> where that person came from (당근), for the ones the office knows it of. */
  vias: ReadonlyMap<string, string>;
  /** Who could not be reached on the phone, from the office's memos; the latest first. kakaoName null: not tied to a KakaoTalk friend. */
  absent: (Absent & { key: string; name: string; kakaoName: string | null })[];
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
  /** The photos of a saved text are on their way. */
  const [loadingText, setLoadingText] = useState(false);
  const pending = saving || ai.pending || loadingText;
  const router = useRouter();
  const { ask, sheet } = useConfirm();

  // The app stays open for days: show the list the server has now (it asks the office every 10 minutes).
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), 5 * 60_000);
    return () => clearInterval(timer);
  }, [router]);

  // Back from the office: whoever was marked 부재중 there is shown here.
  useEffect(() => {
    const sync = () => void syncLeads().catch(() => {});
    sync();
    window.addEventListener("focus", sync);
    return () => window.removeEventListener("focus", sync);
  }, []);

  const [query, setQuery] = useState("");
  /** Which of the lists is shown. */
  const [tab, setTab] = useState<"students" | "friends" | "absent">("students");
  /** Of the 부재중 list only this round; null: all. */
  const [round, setRound] = useState<Absent["round"] | null>(null);
  /** The text a round brought along by itself: it goes when that round is left. */
  const [roundText, setRoundText] = useState<string | null>(null);
  // Of each filter several can be chosen: any of them is enough. Every filter with something chosen has to fit.
  const [semesterIds, setSemesterIds] = useState<number[]>([]);
  const [lectureNames, setLectureNames] = useState<string[]>([]);
  const [conditions, setConditions] = useState<Condition[]>([]);
  const [studentClasses, setStudentClasses] = useState<StudentClass[]>([]);
  const [groupIds, setGroupIds] = useState<number[]>([]);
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
  /** The people handed over by another page (가망·그룹, 오피스, 카톡 친구, 발송 내역): only they are shown. */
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
  // Chosen ones that are not offered any more do not filter.
  const semester = useMemo(() => semesterIds.filter((id) => semesters.some((item) => item.id === id)), [semesterIds, semesters]);
  const lectures = useMemo(
    () => [...new Set(students.flatMap((student) => student.courses.filter((course) => semester.length === 0 || semester.includes(course.semester.id)).map((course) => course.lecture)))].sort(),
    [students, semester],
  );
  const lecture = useMemo(() => lectureNames.filter((name) => lectures.includes(name)), [lectureNames, lectures]);
  /** A course these do not have is not chosen any more: it must not come back later unseen. */
  const chooseSemesters = (ids: number[]) => {
    const offered = new Set(students.flatMap((student) => student.courses.filter((course) => ids.length === 0 || ids.includes(course.semester.id)).map((course) => course.lecture)));
    setSemesterIds(ids);
    setLectureNames(lecture.filter((name) => offered.has(name)));
  };
  const inGroups = useMemo(() => {
    const chosen = friendGroups.filter((item) => groupIds.includes(item.id));
    return chosen.length > 0 ? new Set(chosen.flatMap((item) => item.names)) : null;
  }, [friendGroups, groupIds]);

  // The courses that pass the filters: shown in the list, and the ones {과목} and {진도율} talk about.
  const coursesOf = useMemo(() => {
    return new Map(
      [...students, ...guests].map((student) => [
        student.id,
        student.courses.filter(
          (course) => (semester.length === 0 || semester.includes(course.semester.id)) && (lecture.length === 0 || lecture.includes(course.lecture)) && meets(course, conditions) && (!notes || notes.get(student.id)?.[course.id] !== undefined),
        ),
      ]),
    );
  }, [students, guests, semester, lecture, conditions, notes]);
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
  const narrowed = semester.length > 0 || lecture.length > 0 || conditions.length > 0;
  const absentBy = useMemo(() => new Map(absent.flatMap((person) => (person.kakaoName ? [[person.kakaoName, person] as const] : []))), [absent]);
  /** Who is among the students and passes the filters, and the same of the friends; the search is on top of that. */
  const lists = useMemo(() => {
    const among = (student: Student) => (!picked || isAmong(student, picked.names)) && (!inGroups || inGroups.has(student.kakaoName ?? ""));
    return {
      students: students.filter((student) => coursesOf.get(student.id)!.length > 0 && (studentClasses.length === 0 || studentClasses.some((key) => CLASSES[key].test(student))) && among(student)),
      friends: guests.filter(among),
      absent: [...students, ...guests]
        .flatMap((student) => {
          const since = absentBy.get(student.kakaoName ?? "");
          return since && (round === null || since.round === round) && among(student) ? [{ student, on: since.on }] : [];
        })
        .sort((a, b) => b.on.localeCompare(a.on))
        .map(({ student }) => student),
    };
  }, [students, guests, coursesOf, studentClasses, picked, inGroups, absentBy, round]);
  const pickedStudents = picked !== null && students.some((student) => isAmong(student, picked.names));
  /** The filters about courses are on the screen. */
  const forStudents = group !== null || (picked ? pickedStudents : tab === "students");
  const listed = useMemo(() => {
    if (group) return lists.students;
    if (picked) return narrowed || studentClasses.length > 0 ? lists.students : [...lists.students, ...lists.friends];
    return lists[tab];
  }, [lists, group, picked, narrowed, studentClasses, tab]);
  const listedIds = useMemo(() => new Set(listed.map((student) => student.id)), [listed]);
  const q = query.trim().toLowerCase();
  const isFound = (student: Student) => `${student.name} ${student.loginId} ${student.kakaoName ?? ""}`.toLowerCase().includes(q);
  const visible = q ? listed.filter(isFound) : listed;
  /** Found in another list only. */
  const otherTab = tab === "students" || (tab === "absent" && !students.some(isFound)) ? "friends" : "students";
  const elsewhere = q && visible.length === 0 && !group && !picked ? (otherTab === "friends" ? guests : students).filter(isFound).length : 0;
  /** In the 부재중 list, but nobody knows yet which KakaoTalk friend they are. */
  const untied = tab === "absent" && !group && !picked ? absent.filter((person) => !person.kakaoName && (round === null || person.round === round)) : [];
  /** Ticks these people too. Whoever is ticked already stays ticked for the same courses. */
  const tick = (people: Student[]) =>
    setSelected((current) => {
      const tickOf = (student: Student): Tick => (student.id < 0 ? { ...ALL_COURSES, friend: student.kakaoName! } : narrowed ? { courses: coursesOf.get(student.id)!.map((course) => course.id), conditions } : ALL_COURSES);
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
    const { courses, conditions: then } = selected.get(student.id) ?? ALL_COURSES;
    if (courses.length === 0 && narrowed && listedIds.has(student.id)) return coursesOf.get(student.id)!;
    return reasonCourses(student).filter((course) => courses.length === 0 || (courses.includes(course.id) && meets(course, then)));
  };
  const isOutdated = (student: Student) => student.courses.length > 0 && coursesFor(student).length === 0;
  const busyReceivers = receivers.filter((student) => student.busy);
  const textOf = (student: Student) => {
    const own = edited[student.id];
    if (own !== undefined) return { text: own, open: [] as string[] };
    return fillFor(student, coursesFor(student));
  };
  const matchesOf = (student: Student, courses = coursesFor(student)) => manualMatches(forStudent(template, student.allCare), courses, today);
  const fillFor = (student: Student, courses: Course[]) => fillByHand(fillVia(forStudent(template, student.allCare), vias.get(student.kakaoName ?? "") ?? null), tokenValues(student.name, matchesOf(student, courses), common), fills);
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
  for (const token of drafts.length > 0 ? drafts.flatMap((draft) => draft.open) : fillByHand(fillVia(template, null), SHOWN_VALUES, {}).open) openTokens.set(token, (openTokens.get(token) ?? 0) + 1);

  const matches = useMemo(() => friendsOfStudents(students, friendNames, payers), [students, friendNames, payers]);
  const unlinked = students.filter((student) => !student.kakaoName).length;

  const removeReceivers = (ids: number[]) => setSelected((current) => new Map([...current].filter(([id]) => !ids.includes(id))));
  const toggle = (student: Student) => (selected.has(student.id) ? removeReceivers([student.id]) : tick([student]));
  const careable = receivers.filter((student) => student.id > 0 && student.veteran === null);
  const payerOfGuest = useMemo(() => new Map(guests.map((guest) => [guest.id, findPayer(guest.kakaoName!, payers)?.how ?? null])), [guests, payers]);
  const guestKind = (id: number) => {
    const how = payerOfGuest.get(id);
    return how === "sure" ? "sure" : how ? "other" : "none";
  };
  const allSelected = visible.length > 0 && visible.every((student) => selected.has(student.id));
  /** Whoever is not in this list, and friends ticked one by one, stay as they are either way. */
  const selectAll = () => (allSelected ? removeReceivers(visible.map((student) => student.id)) : tick(visible));

  /** Photos and files that came with a saved text go when that text goes; ones attached by hand stay. */
  const dropSavedFiles = () => {
    if (!files.some((file) => savedFrom.get(file)?.withText)) return;
    setFiles((current) => current.filter((file) => !savedFrom.get(file)?.withText));
    setImageFirst(false); // was set for those
  };
  const changeTemplate = async (text: string) => {
    if (ai.pending) return false; // the AI's text is about to take its place
    const count = Object.keys(edited).length;
    if (count > 0 && !(await ask({ title: "문구를 바꿀까요?", body: `${count}명에게 따로 고쳐 쓴 문구는 사라집니다.`, yes: "바꾸기" }))) return false;
    setEdited({});
    setTemplate(text);
    setRoundText(null); // chosen by hand
    return true;
  };
  /** The text is one that can be had again: it may be replaced without asking. */
  const known = [DEFAULT_TEXT, "", ...aiTexts, ...Object.values(FIRST_TEXT), ...[...templates, ...officeTexts, ...savedTexts].map((item) => item.text)].includes(template);
  const boxes = template.split(MESSAGE_BREAK);
  const box = Math.min(activeBox, boxes.length - 1);
  const knownTexts = new Set(["", DEFAULT_TEXT, ...aiTexts, ...Object.values(FIRST_TEXT), ...[...templates, ...officeTexts, ...savedTexts].flatMap((item) => [item.text, ...item.text.split(MESSAGE_BREAK)])].map((text) => text.trim()));
  /** Into the box being written in; a text of several messages takes several boxes. */
  const loadText = async (text: string, saved?: SavedText) => {
    if (loadingText) return;
    const alone = boxes.every((other, index) => index === box || !other.trim());
    // Only photos: they join the text that is there.
    const photosOnly = saved !== undefined && !text.trim();
    if (!photosOnly && !knownTexts.has(boxes[box].trim()) && !ai.pending && !(await ask({ title: boxes.length > 1 ? `${box + 1}번째 메시지를 바꿀까요?` : "문구를 바꿀까요?", body: "쓰고 있던 문구가 사라집니다. 남겨 두려면 먼저 ‘지금 문구 저장’을 눌러 주세요.", yes: "바꾸기" }))) return;
    let added: File[] = [];
    // All of its photos are there already: they stay as they are, in the order somebody may have put them in.
    const here = files.filter((file) => saved && savedFrom.get(file)?.id === saved.id).map((file) => file.name).sort();
    const complete = saved !== undefined && here.length > 0 && here.join("\n") === saved.files.map((file) => file.name).sort().join("\n");
    if (saved && saved.files.length > 0 && !complete) {
      setLoadingText(true);
      setNotice(null);
      try {
        added = await Promise.all(saved.files.map((file) => savedFile(file, saved)));
      } catch {
        return setNotice({ tone: "error", text: `‘${saved.label}’에 저장한 사진·파일을 불러오지 못했습니다. 다시 눌러 주세요. 계속 안 되면 사진을 다시 붙여 저장해 주세요.` });
      } finally {
        setLoadingText(false);
      }
    }
    if (!photosOnly) {
      if (!(await changeTemplate([...boxes.slice(0, box), ...text.split(MESSAGE_BREAK), ...boxes.slice(box + 1)].join(MESSAGE_BREAK)))) return;
      setWritten(null);
    }
    // The replaced text takes its photos along, unless there is a text in another box: they may belong to that one.
    const stays = (file: File) => {
      const from = savedFrom.get(file);
      return !from || (from.id === saved?.id ? complete : !(from.withText && alone && !photosOnly));
    };
    setFiles((current) => inSendOrder([...current.filter(stays), ...added], (file) => isImageType(file.type)));
    // Photos that only join others, or are gone again, do not decide about the ones that stay.
    if (saved && saved.files.length > 0) {
      if (!photosOnly || files.length === 0) setImageFirst(saved.imageFirst);
    } else if (files.some((file) => !stays(file))) setImageFirst(false);
  };
  const absentTexts = officeTexts.filter((item) => isAbsentText(item.id));
  /** Shows a list, and with nobody chosen and nothing written yet also the text for it. */
  const showList = (next: typeof tab, nextRound: Absent["round"] | null) => {
    setTab(next);
    setRound(nextRound);
    if (pending || receivers.length > 0 || files.length > 0 || Object.keys(edited).length > 0) return;
    // A text somebody chose stays, but choosing another round asks for that round's.
    if (template !== DEFAULT_TEXT && template !== roundText && !(nextRound !== null && absentTexts.some((item) => item.text === template))) return;
    const own = absentTexts.find((item) => nextRound !== null && item.id === absentTextId(nextRound))?.text ?? null;
    setTemplate(own ?? DEFAULT_TEXT);
    setRoundText(own);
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
    const tooBig = attachmentsProblem(files);
    if (tooBig) return setNotice({ tone: "error", text: tooBig });
    if (savedTexts.some((item) => item.label === label) && !(await ask({ title: `‘${label}’ 문구를 바꿀까요?`, body: "같은 이름으로 저장한 문구와 사진·파일이 지금 것으로 바뀝니다.", yes: "바꾸기" }))) return;
    const form = new FormData();
    form.set("label", label);
    form.set("text", template);
    if (imageFirst) form.set("imageFirst", "on");
    files.forEach((file) => form.append("files", file));
    run(
      () => saveText(form),
      ({ id }) => {
        setNewLabel(null);
        // They are that text's own from now on: loading it again must not attach them twice.
        if (id !== undefined) files.forEach((file) => savedFrom.set(file, { id, withText: template.trim() !== "" }));
      },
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
    if (aiTexts.includes(template) || Object.values(FIRST_TEXT).includes(template)) {
      setTemplate(DEFAULT_TEXT);
      dropSavedFiles();
    }
    setSelected(new Map());
  };
  const closeReview = () => {
    setReviewing(false);
    setReviewOrder(null);
  };
  /** Shows everybody again; the ticks stay. */
  const closePicked = () => {
    setPicked(null);
    setToTick(new Set());
  };
  /** What the list is narrowed down by, in words. */
  const filters = [
    ...(forStudents
      ? [
          ...semesters.filter((item) => semester.includes(item.id)).map((item) => `${shortDay(item.start)} 개강반`),
          ...lecture,
          ...[...PROGRESS, ...EXAMS].filter((item) => conditions.includes(item.value)).map((item) => item.label),
          ...studentClasses.map((key) => CLASSES[key].label),
        ]
      : []),
    ...friendGroups.filter((item) => groupIds.includes(item.id)).map((item) => item.name),
  ];
  const clearFilters = () => {
    setQuery("");
    setSemesterIds([]);
    setLectureNames([]);
    setConditions([]);
    setStudentClasses([]);
    setGroupIds([]);
  };
  /** Shows only these people, all of them checked, and nobody else is. */
  const openPicked = (groupId: number | null, title: string, names: string[]) => {
    if (reason) {
      closeGroup();
      setTemplate(DEFAULT_TEXT); // the text was about those students' courses
      dropSavedFiles();
    }
    clearFilters();
    setEdited({});
    setFills({});
    setSelected(new Map());
    setPicked({ groupId, title, names: new Set(names), from: null });
    setToTick(new Set(names));
  };
  // From the menu it starts with everybody again. The ticks stay, and PickedOutside names them.
  useMenuOpen("/students", closePicked);
  usePick("/students", async (pick) => {
    // Somebody handed over while this page is shown already (한평생톡으로 보내기 in the office).
    if (saving) return setNotice({ tone: "error", text: "보낼 준비를 하는 중이라 받는 사람을 바꾸지 않았습니다. 끝난 뒤 오피스에서 다시 눌러 주세요." });
    closeReview(); // never other people under the list being looked over
    setHistory(null);
    const { text } = pick;
    const own = Object.keys(edited).length > 0 || files.length > 0 || ((reason !== null || text !== undefined) && !known);
    if (own && !(await ask({ title: "받는 사람을 바꿀까요?", body: `이 화면에서 ${text === undefined ? "따로 고친" : "쓰던"} 문구와 붙여 둔 파일은 사라집니다.`, yes: "바꾸기" }))) return;
    setFiles([]);
    openPicked(pick.groupId, pick.title, pick.friends.map((friend) => (friend.studentId && students.some((student) => student.id === friend.studentId) ? studentKey(friend.studentId) : friend.name)));
    if (text === undefined) return;
    setRoundText(null);
    setWritten(null);
    setImageFirst(false);
    setActiveBox(0);
    setTemplate(text);
  });
  /** Shows a reason's students with everybody checked who can get a message and gets or got none today. */
  const openGroup = async (next: Group) => {
    if (next.reason === reason) return closeGroup();
    if ((!known || Object.keys(edited).length > 0) && !(await ask({ title: "문구를 바꿀까요?", body: "쓰고 있던 문구가 사라지고, 이 학생들에게 맞는 문구로 바뀝니다.", yes: "바꾸기" }))) return;
    const ids = new Set(next.students.map((student) => student.id));
    clearFilters();
    setPicked(null);
    setToTick(new Set());
    setTab("students");
    setReason(next.reason);
    setSelected(new Map(students.filter((student) => ids.has(student.id) && student.kakaoName && !student.busy).map((student) => [student.id, ALL_COURSES])));
    setEdited({});
    setFills({});
    setWritten(null);
    ai.setNotice(null);
    setTemplate(FIRST_TEXT[next.reason]);
    dropSavedFiles();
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
  /** The round this text was written for, when that is not the round somebody is at. */
  const otherRound = (student: Student) => {
    const at = absentBy.get(student.kakaoName ?? "")?.round;
    const written = edited[student.id] === undefined ? ROUNDS.find((number) => absentTexts.some((item) => item.id === absentTextId(number) && item.text === template)) : undefined;
    return at && written && at !== written ? { at, written } : null;
  };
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
      const sender = left.filter(isSender);
      const blank = blankLeft(text);
      const word = dayWordProblem(template, text, matchesOf(student), today);
      const out = leftOut(student);
      const wrong = otherRound(student);
      return {
        id: student.id,
        name: student.name,
        kakaoName: student.kakaoName,
        text,
        edited: edited[student.id] !== undefined,
        candidates,
        stop: doubt ?? (isOutdated(student) ? "고를 때의 과목이나 조건에 더는 맞지 않아요. 빼거나, 닫고 다시 골라 주세요." : null) ?? (sender.length > 0 ? `${sender.join(" ")} 자리가 비어 있어요. 닫고 내 이름이나 전화번호를 채워 주세요.` : null) ?? (messages.length === 0 && files.length === 0 ? "보낼 문구가 비어 있어요." : messagesProblem(messages)),
        warnings: [
          byName && !doubt && (candidates.length === 0 ? "카톡에서 학생 이름으로 찾아 보내요. 불러온 카톡 친구 중에는 이 이름이 없어요. 카톡 친구가 아니면 보낼 수 없어요." : candidates.length === 1 ? "카톡에서 학생 이름으로 찾아 보내요. 아래 친구가 맞으면 눌러 주세요." : `이름이 같은 카톡 친구가 ${candidates.length}명이라 그대로는 보내지지 않아요. 맞는 친구를 눌러 주세요.`),
          student.busy && `${student.busy}: 오늘 두 번째 카톡일 수 있어요.`,
          wrong && `부재중 ${wrong.at}차인 사람인데 부재 ${wrong.written}차 문구예요.`,
          left.length > sender.length && `${left.filter((token) => !isSender(token)).join(" ")} 표시가 글자 그대로 가요.`,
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
  const revert = (id: number) => setEdited((current) => Object.fromEntries(Object.entries(current).filter(([key]) => Number(key) !== id)));

  const send = (account: string | null) => {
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
        if (result.id) markReviewed(result.id, account); // looked over just now: not asked a second time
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
  /** Somebody who gets it, or could, is a student: only then the text can be about courses and exams. */
  const aboutStudents = receivers.length > 0 ? receivers.some((student) => student.id > 0) : forStudents;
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
          needs={{
            photos: files.some((file) => isImageType(file.type)),
            files: files.some((file) => !isImageType(file.type)),
            multi: files.length > OLD_MAX_ATTACHMENTS || items.some((item) => !item.stop && (!item.kakaoName || splitMessages(item.text).length > 1)),
          }}
          onSend={send}
          onClose={closeReview}
        />
      )}
      {history !== null && <HistorySheet name={history.kakaoName ?? history.name} studentId={history.id > 0 ? history.id : undefined} onClose={() => setHistory(null)} />}
      <header className="mb-4 flex flex-wrap items-end gap-2">
        <div className="mr-auto">
          <h1 className="text-[26px] leading-tight font-bold">누구에게 보낼까요?</h1>
          <p className="mt-1.5 text-[15px] text-muted" suppressHydrationWarning>
            {manager} 담당 · {new Date(syncedAt).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })} 학생 정보
          </p>
        </div>
        <button type="button" className="btn bg-surface" disabled={pending} onClick={() => run(reloadStudents)}>
          새로고침
        </button>
      </header>
      <NoticeBar notice={notice} onClose={() => setNotice(null)} />
      {listProblem && <p className="mb-4 rounded-2xl bg-danger-soft px-5 py-4 text-[15px] text-danger">{listProblem}. 그동안 자동발송은 멈춥니다.</p>}

      {!picked && (
        <section className="mb-4" aria-label="오늘 챙길 학생">
          {stale && <p className="mb-2 text-sm text-warn">학생 정보가 오래되어 지금과 다를 수 있어요. 보내기 전에 새로고침해 주세요.</p>}
          <div className="flex flex-wrap items-center gap-1.5">
            <h2 className="mr-1.5 text-[15px] font-bold">오늘 챙길 학생</h2>
            {groups.length === 0 && <p className="text-[15px] text-muted">오늘은 따로 챙길 학생이 없어요.</p>}
            {groups.map((item) => (
              <button
                key={item.reason}
                type="button"
                title={item.hint}
                className="inline-flex min-h-11 items-center gap-2 rounded-2xl bg-surface py-1.5 pr-2 pl-4 text-left text-[15px] font-medium transition hover:bg-fill-strong aria-pressed:outline-2 aria-pressed:outline-accent disabled:opacity-60"
                aria-pressed={reason === item.reason}
                disabled={pending}
                onClick={() => openGroup(item)}
              >
                {item.title}
                <span className={`tag text-sm font-bold ${REASON_STYLE[item.reason]}`}>{item.students.length}명</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <section className="card flex flex-col p-5 lg:sticky lg:top-4 lg:z-10 lg:max-h-[calc(100dvh-2rem)]" aria-label="받는 사람 고르기">
          {group && (
            <div className="mb-3 flex items-center gap-2">
              <p className="mr-auto min-w-0 text-[17px] font-bold">
                {group.title} <span className="text-accent">{group.students.length}명</span>
                {group.hint && <span className="block text-sm font-normal text-muted">{group.hint}</span>}
              </p>
              <button type="button" className="btn px-3 py-1.5 text-sm" disabled={pending} onClick={closeGroup}>
                모든 학생 보기
              </button>
            </div>
          )}
          {picked && (
            <div className="mb-3">
              <div className="flex items-center gap-2">
                <p className="mr-auto min-w-0 text-[17px] font-bold break-words">
                  {friendGroups.find((item) => item.id === picked.groupId)?.name ?? picked.title} <span className="text-accent">{picked.names.size}명</span>
                </p>
                <button type="button" className="btn shrink-0 px-3 py-1.5 text-sm" disabled={pending} onClick={closePicked}>
                  모두 보기
                </button>
              </div>
              {toTick.size > 0 && <p className="mt-1.5 text-sm text-danger">{toTick.size}명은 카톡 친구 목록에 없어서 빠졌어요.</p>}
            </div>
          )}
          {!group && !picked && (
            <div className="mb-3 grid grid-cols-3 gap-1 rounded-2xl bg-fill p-1" role="group" aria-label="목록">
              {(
                [
                  ["students", `학생 ${students.length}명`],
                  ["friends", `카톡 친구 ${guests.length}명`],
                  ["absent", `부재중 ${absent.length}명`],
                ] as const
              ).map(([key, label]) => (
                <button key={key} type="button" className="min-h-10 rounded-xl text-[15px] font-medium text-body transition aria-pressed:bg-surface aria-pressed:font-bold aria-pressed:text-foreground aria-pressed:shadow-sm" aria-pressed={tab === key} onClick={() => showList(key, null)}>
                  {label}
                </button>
              ))}
            </div>
          )}
          {!group && !picked && tab === "absent" && (
            <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="몇 차 부재">
              {[null, ...ROUNDS].map((number) => (
                <button key={number ?? 0} type="button" className="chip aria-pressed:bg-accent-soft aria-pressed:font-bold aria-pressed:text-accent" aria-pressed={round === number} onClick={() => showList("absent", number)}>
                  {number === null ? "모두" : `${number}차`} {number === null ? absent.length : absent.filter((person) => person.round === number).length}명
                </button>
              ))}
            </div>
          )}
          <input className="input shrink-0" type="search" placeholder={forStudents ? "이름이나 아이디로 찾기" : "카톡 친구 이름으로 찾기"} aria-label="받는 사람 찾기" value={query} onChange={(event) => setQuery(event.target.value)} />
          <div className="mt-2 flex flex-wrap items-center gap-1.5 empty:hidden" role="group" aria-label="필터">
            {forStudents && (
              <>
                <FilterMenu label="개강반" options={semesters.map(({ id, name, start }) => ({ value: id, label: `${shortDay(start)} 개강반 · ${name}` }))} value={semester} onChange={chooseSemesters} />
                <FilterMenu label="과목" options={lectures.map((name) => ({ value: name, label: name }))} value={lecture} onChange={setLectureNames} />
                <FilterMenu label="진도" options={PROGRESS} value={conditions.filter((key) => PROGRESS.some((item) => item.value === key))} onChange={(next) => setConditions([...next, ...conditions.filter((key) => !PROGRESS.some((item) => item.value === key))])} />
                <FilterMenu label="시험" options={EXAMS} value={conditions.filter((key) => EXAMS.some((item) => item.value === key))} onChange={(next) => setConditions([...conditions.filter((key) => !EXAMS.some((item) => item.value === key)), ...next])} />
                <FilterMenu label="반" options={CLASS_OPTIONS.map((item) => ({ ...item, label: `${item.label} ${students.filter(CLASSES[item.value].test).length}명` }))} value={studentClasses} onChange={setStudentClasses} />
              </>
            )}
            {friendGroups.length > 0 && !group && !picked && (
              <FilterMenu label="그룹" options={friendGroups.map((item) => ({ value: item.id, label: `${item.name} (${new Set(item.names).size}명)` }))} value={groupIds} onChange={setGroupIds} />
            )}
            {filters.length > 0 && (
              <button type="button" className="px-2 text-sm text-muted underline-offset-2 hover:underline" onClick={clearFilters}>
                필터 초기화
              </button>
            )}
          </div>

          {unlinked > 0 && !picked && forStudents && (
            <details className="mt-3 rounded-2xl bg-warn-soft px-4 py-2.5 text-[15px] text-warn">
              <summary className="cursor-pointer font-medium">{unlinked}명은 카톡 이름이 아직 없어요{matches.length > 0 && ` · ${matches.length}명은 찾았어요`}</summary>
              <p className="mt-1 text-sm">그대로 골라도 돼요. 카톡에서 학생 이름으로 찾아 보내요. 연결해 두면 더 확실해요.</p>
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
                  <button type="button" className="btn my-2 bg-surface" disabled={pending} onClick={() => run(() => linkStudents(matches.map(({ id, kakaoName }) => ({ studentId: id, kakaoName }))))}>
                    {matches.length}명 연결하기
                  </button>
                </>
              ) : friendNames.length === 0 ? (
                <Link href="/friends/import" className="btn my-2 bg-surface">
                  카톡 친구 불러오기
                </Link>
              ) : (
                <p className="mt-1 text-sm">학생 옆의 ‘카톡 이름 넣기’를 눌러 주세요.</p>
              )}
            </details>
          )}

          {untied.length > 0 && (
            <div className="mt-3 rounded-2xl bg-warn-soft px-4 py-3 text-[15px] text-warn">
              <p>{untied.length}명은 어느 카톡 친구인지 몰라 고를 수 없어요. 이름을 눌러 연결해 주세요.</p>
              <p className="mt-1.5 flex max-h-24 flex-wrap gap-x-3 gap-y-1 overflow-y-auto">
                {untied.map((person) => (
                  <Link key={person.key} href="/office" className="font-medium underline underline-offset-2" onClick={() => putLook(person.name)}>
                    {person.name} {person.round}차
                  </Link>
                ))}
              </p>
            </div>
          )}

          <div className="mt-2 flex min-h-11 items-center gap-3 px-2">
          <label className="flex cursor-pointer items-center gap-3 text-[15px] font-medium">
            <input
              type="checkbox"
              className="check"
              disabled={visible.length === 0}
              checked={allSelected}
              onChange={selectAll}
            />
            모두 선택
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
          <ul className="max-h-[70dvh] min-h-80 flex-1 overflow-y-auto lg:max-h-none">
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
                <li key={student.id} className={`border-b border-border px-2 py-3 [contain-intrinsic-size:auto_3.25rem] [content-visibility:auto] last:border-0 ${checked ? "bg-accent-soft" : "hover:bg-fill"}`}>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <label className="flex max-w-full min-w-0 cursor-pointer items-center gap-3">
                      <input id={boxId} type="checkbox" className="check" aria-label={student.id > 0 ? student.name : (student.kakaoName ?? student.name)} checked={checked} onChange={() => toggle(student)} />
                      <span className="min-w-0 text-base font-bold break-words">{student.id > 0 ? student.name : student.kakaoName}</span>
                    </label>
                    {courses.length > 0 && (
                      <label htmlFor={boxId} className="cursor-pointer text-sm text-body">
                        {[...new Set(courses.map((course) => course.semester.start))].sort().map(shortDay).join("·")} 개강반 · <strong>{student.courses.length}과목</strong>
                      </label>
                    )}
                    {absentBy.has(student.kakaoName ?? "") && (
                      <span className="tag bg-warn-soft text-warn">
                        부재중 {absentBy.get(student.kakaoName!)!.round}차 · {shortDay(absentBy.get(student.kakaoName!)!.on)}
                      </span>
                    )}
                    {student.busy && <span className="tag bg-fill-strong text-body">{student.busy}</span>}
                    {student.veteran && <span className="tag bg-warn-soft text-warn">보훈특별반</span>}
                    {student.veteran === null && student.allCare && <span className="tag bg-accent-soft text-accent">올케어반</span>}
                    {student.autoOff && <span className="tag bg-fill-strong text-body">자동발송 끔</span>}
                    {student.id < 0 && guestKind(student.id) !== "none" && <span className="tag bg-fill-strong text-body">{guestKind(student.id) === "sure" ? "SD 결제 학생" : "SD에 비슷한 이름"}</span>}
                    {!student.kakaoName && (
                      <button type="button" className="tag bg-warn-soft text-warn" onClick={() => setEditing({ id: student.id, name: student.name })}>
                        카톡 이름 넣기
                      </button>
                    )}
                    <button type="button" className="ml-auto shrink-0 py-1 text-sm text-muted underline-offset-2 hover:underline" aria-expanded={isOpen} aria-label={`${student.name} 자세히`} onClick={() => setOpened(isOpen ? null : student.id)}>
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
            {visible.length === 0 && (
              <li className="space-y-3 px-4 py-12 text-center text-[15px] text-muted">
                {tab === "absent" && !group && !picked && !q && filters.length === 0 ? (
                  <p>{untied.length > 0 ? "연결하면 여기에서 고를 수 있어요." : round === null ? "오피스 상담 메모에서 ‘+ 부재중 1차’를 골라 저장하면 여기에 모여요." : `부재중 ${round}차인 사람이 없어요.`}</p>
                ) : (q ? lists[tab].length : tab === "friends" ? guests.length : students.length) === 0 && filters.length === 0 && !group && !picked ? (
                  <p>{tab === "friends" ? "학생이 아닌 카톡 친구가 아직 없어요. ‘카톡 친구’ 화면에서 추가하면 여기에 보여요." : "담당 학생이 없어요."}</p>
                ) : (
                  <p>
                    {[q && `‘${query.trim()}’ 검색`, ...filters.map((name) => `‘${name}’`)].filter(Boolean).join(", ") || "이 목록"}에 맞는 {forStudents ? "학생" : "사람"}이 없어요.
                  </p>
                )}
                <div className="flex flex-wrap justify-center gap-2">
                  {elsewhere > 0 && (
                    <button type="button" className="btn btn-primary" onClick={() => showList(otherTab, null)}>
                      {otherTab === "friends" ? "카톡 친구" : "학생"} 목록에서 {elsewhere}명 보기
                    </button>
                  )}
                  {(q || filters.length > 0 || picked) && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        clearFilters();
                        closePicked();
                      }}
                    >
                      모두 보기
                    </button>
                  )}
                </div>
              </li>
            )}
          </ul>
          <datalist id="kakao-friends">
            {[...new Set(friendNames)].map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </section>

        <section className="card p-5 pb-0" aria-label="카톡 쓰기">
          <div className="mb-2 flex items-center">
            <p className="mr-auto text-[15px] font-bold">문구 불러오기</p>
            <button type="button" className="btn px-3 py-1.5 text-sm" disabled={pending || (template === (reason ? FIRST_TEXT[reason] : DEFAULT_TEXT) && files.length === 0 && Object.keys(edited).length === 0)} onClick={resetText}>
              문구 초기화
            </button>
          </div>
          {aboutStudents && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {templates.map((item) => (
                <button key={item.label} type="button" className="chip" onClick={() => loadText(item.text)}>
                  {item.label}
                </button>
              ))}
            </div>
          )}
          {officeTexts.length > 0 && (
            <div className="mb-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="오피스 문구">
              <span className="mr-1 text-sm text-muted">오피스 문구</span>
              {officeTexts.map((item) => (
                <button key={item.id} type="button" className="chip" disabled={pending} onClick={() => loadText(item.text)}>
                  {item.label}
                </button>
              ))}
            </div>
          )}
          <div className="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="내 문구">
            <span className="mr-1 text-sm text-muted">내 문구</span>
            {savedTexts.map((item) => (
              <span key={item.id} className="inline-flex items-center rounded-full bg-fill">
                <button type="button" className="chip pr-2" disabled={pending} onClick={() => loadText(item.text, item)}>
                  {item.label}
                  {partsOf(item) && <span className="ml-1 text-sm text-muted">{partsOf(item)}</span>}
                </button>
                <button
                  type="button"
                  className="px-2.5 py-1.5 text-sm text-muted hover:text-danger"
                  aria-label={`${item.label} 문구 삭제`}
                  disabled={pending}
                  onClick={async () => (await ask({ title: `‘${item.label}’ 문구를 삭제할까요?`, yes: "삭제" })) && run(() => deleteText(item.id))}
                >
                  ×
                </button>
              </span>
            ))}
            {newLabel === null ? (
              <button type="button" className="chip" disabled={pending || (!template.trim() && files.length === 0)} onClick={() => setNewLabel("")}>
                + 지금 문구{files.length > 0 && "·사진"} 저장
              </button>
            ) : (
              <form
                className="flex w-full flex-wrap gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  keepText();
                }}
              >
                <input className="input min-w-0 flex-1" aria-label="문구 이름" placeholder="문구 이름 (예: 상담 안내)" maxLength={20} autoFocus value={newLabel} onChange={(event) => setNewLabel(event.target.value)} onKeyDown={(event) => event.key === "Escape" && setNewLabel(null)} />
                <button type="submit" className="btn btn-primary shrink-0" disabled={pending || !newLabel.trim()}>
                  저장
                </button>
                <button type="button" className="btn shrink-0" onClick={() => setNewLabel(null)}>
                  취소
                </button>
                {files.length > 0 && <p className="w-full text-sm text-muted">붙여 둔 사진·파일 {files.length}개도 함께 저장해요.</p>}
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
          <MessagesField value={template} onChange={changeTemplate} active={box} onActive={setActiveBox} readOnly={ai.pending || loadingText} tokens={aboutStudents ? TOKENS : FRIEND_TOKENS} careOnly={aboutStudents} />
          {openTokens.size > 0 && (
            <div className="mt-3 rounded-2xl bg-warn-soft p-3.5">
              <p className="text-[15px] font-bold text-warn">자동으로 못 채운 칸이 있어요</p>
              <p className="mt-0.5 text-sm text-warn">넣을 말을 적거나 문구에서 빼 주세요. {[...openTokens.keys()].some(isSender) ? "내 이름과 전화번호는 채워야 보낼 수 있어요." : "그냥 두면 글자 그대로 가요."}</p>
              <ul className="mt-2.5 space-y-2">
                {[...openTokens].map(([token, count]) => (
                  <li key={token} className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-bold">{token}</span>
                    <span className="text-sm text-muted">{drafts.length === 0 || count === drafts.length ? "모두에게" : `정보가 없는 ${count}명에게`}</span>
                    <input className="input min-w-40 flex-1 bg-surface py-2" aria-label={`${token} 대신 넣을 말`} placeholder="대신 넣을 말" maxLength={200} value={fills[token] ?? ""} onChange={(event) => setFills({ ...fills, [token]: event.target.value })} />
                    {token === "{담당자번호}" && fills[token]?.trim() && (
                      <button type="button" className="btn btn-primary" disabled={pending} onClick={() => run(() => savePhone(fills[token]))}>
                        저장하고 계속 쓰기
                      </button>
                    )}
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
                사진·파일을 문구보다 먼저 보내기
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

          {/* Always in sight, however long the text is. */}
          <div className="sticky bottom-0 z-[5] -mx-5 mt-4 rounded-b-3xl border-t border-border bg-surface px-5 pt-3 pb-4">
            <button type="button" className="btn btn-primary btn-big" disabled={pending || problem !== null} onClick={openReview}>
              {drafts.length > 0 ? `${drafts.length}명에게 보낼 내용 검토하기` : "보낼 내용 검토하기"}
            </button>
            <p className="mt-2 text-center text-sm text-muted">{problem ?? "아직 보내지 않아요. 한 명씩 살펴보고 고친 뒤에 보내요."}</p>
          </div>
        </section>
      </div>
    </div>
  );
}
