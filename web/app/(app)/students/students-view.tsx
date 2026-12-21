"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { AttachmentsField } from "@/components/attachments-field";
import { useConfirm } from "@/components/confirm-sheet";
import { NoticeBar } from "@/components/notice-bar";
import { useAction } from "@/components/use-action";
import { CARE_END, CARE_START, careBroken, dayWordProblem, fillTemplate, forStudent, manualMatches, TOKENS, tokenValues, unknownTokens } from "@/lib/auto/rules";
import { usePick } from "@/lib/pick";
import { findPayer, friendsOfStudents, type Payer } from "@/lib/payers";
import type { Course } from "@/lib/sd/types";
import type { Wish } from "@/lib/office";
import { createStudentJob, draftText, linkStudents, reloadStudents, setAllCare, setAutoOff } from "@/lib/student-actions";
import { FIRST_TEXT, type Group, type Reason } from "@/lib/today";

export type Student = { id: number; loginId: string; name: string; kakaoName: string | null; autoOff: boolean; allCare: boolean; /** 보훈대상 여부 from the SD site; null: it does not say, 올케어반 is marked by hand. */ veteran: boolean | null; /** course id -> its exam weeks and the weeks not attended so far. */ weekNotes: Record<number, { midWeek: number | null; midDates: string | null; finalWeek: number | null; finalDates: string | null; missed: number[] }>; /** Why not to write today without a look, e.g. "오늘 보냄". */ busy: string | null; courses: Course[] };

const CONDITIONS = {
  all: { label: "전체", test: () => true },
  under50: { label: "진도 50% 미만", test: (course: Course) => course.progress !== null && course.progress < 50 },
  under80: { label: "진도 80% 미만", test: (course: Course) => course.progress !== null && course.progress < 80 },
  mid: { label: "중간고사 안 봄", test: (course: Course) => !course.midTaken },
  final: { label: "기말고사 안 봄", test: (course: Course) => !course.finalTaken },
  guest: { label: "SD 회원 아님", test: () => false },
} as const;
type Condition = keyof typeof CONDITIONS;

const NOBODY: string[] = [];
const DEFAULT_TEXT = "{이름}님, 안녕하세요. 한평생교육원입니다.\n";

const REASON_STYLE: Record<Reason, string> = {
  due: "bg-danger-soft text-danger",
  exam: "bg-danger-soft text-danger",
  not_started: "bg-warn-soft text-warn",
  missed: "bg-warn-soft text-warn",
  start: "bg-accent-soft text-accent",
};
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
  /** Token values that are the same for everybody. */
  common: Partial<Record<string, string>>;
  manager: string;
  syncedAt: number;
  problem: string;
  today: string;
}) {
  const { pending: saving, notice, setNotice, run } = useAction();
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
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);

  const [template, setTemplate] = useState(DEFAULT_TEXT);
  /** Texts changed by hand for one student; the others follow the template. */
  const [edited, setEdited] = useState<Record<number, string>>({});
  const [writing, setWriting] = useState<number | null>(null);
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
  const [arrivedText, setArrivedText] = useState<{ reason: Reason; text: string; before: string } | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  // A reason that is gone (the day is over, everybody has attended): nobody, not everybody.
  const group = useMemo(() => (reason ? (groups.find((item) => item.reason === reason) ?? { reason, title: "이제 챙길 학생이 없어요", hint: "", students: [] }) : null), [groups, reason]);
  const notes = useMemo(() => group && new Map(group.students.map((student) => [student.id, student.courses])), [group]);

  const semesters = useMemo(
    () => [...new Map(students.flatMap((student) => student.courses.map((course) => [course.semester.id, course.semester.name] as const)))],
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
      setEdited({});
      setWritten({ text: arrivedText.text, before: arrivedText.before });
      setAiTexts((texts) => [...texts, arrivedText.text]);
      setTemplate(arrivedText.text);
    }
  }
  // The group was changed while this page was in the background: whoever left it is not written to any more.
  const live = picked?.groupId ? (friendGroups.find((item) => item.id === picked.groupId)?.names ?? NOBODY) : null;
  if (picked && live && live !== picked.from) {
    const names = new Set(live);
    const left = new Set([...students, ...guests].filter((student) => student.kakaoName !== null && picked.names.has(student.kakaoName) && !names.has(student.kakaoName)).map((student) => student.id));
    setPicked({ ...picked, names, from: live });
    setSelected((current) => new Set([...current].filter((id) => !left.has(id))));
    setToTick((current) => new Set([...[...current].filter((name) => names.has(name)), ...live.filter((name) => !picked.names.has(name))]));
  }
  const arrived = toTick.size > 0 ? [...students, ...guests].filter((student) => student.kakaoName !== null && toTick.has(student.kakaoName)) : [];
  if (arrived.length > 0) {
    setSelected((current) => new Set([...current, ...arrived.map((student) => student.id)]));
    setToTick((current) => new Set([...current].filter((name) => !arrived.some((student) => student.kakaoName === name))));
  }
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    // They have no courses: shown while no filter about courses is on.
    const others = !group && !semester && !lecture && (condition === "all" || condition === "guest") ? guests : [];
    return [...students.filter((student) => coursesOf.get(student.id)!.length > 0), ...others].filter(
      (student) => (!picked || (student.kakaoName !== null && picked.names.has(student.kakaoName))) && (!q || `${student.name} ${student.loginId} ${student.kakaoName ?? ""}`.toLowerCase().includes(q)),
    );
  }, [students, guests, coursesOf, query, group, semester, lecture, condition, picked]);

  // Only people still in the list: nobody is messaged because of a check mark hidden by a filter.
  const receivers = visible.filter((student) => selected.has(student.id) && student.kakaoName);
  const busyReceivers = receivers.filter((student) => student.busy);
  const textOf = (student: Student) => {
    const own = edited[student.id];
    if (own !== undefined) return { text: own, missing: [] as string[] };
    return fillTemplate(forStudent(template, student.allCare), tokenValues(student.name, matchesOf(student), common));
  };
  const matchesOf = (student: Student) => manualMatches(forStudent(template, student.allCare), coursesOf.get(student.id)!, today);
  /** The card lists these courses, but a text with a week or an exam is about one date (manualMatches). */
  const leftOut = (student: Student) => {
    const used = new Set(matchesOf(student).map(({ course }) => course.id));
    return group ? coursesOf.get(student.id)!.filter((course) => !used.has(course.id)).map((course) => course.lecture) : [];
  };
  const drafts = receivers.map((student) => ({ student, ...textOf(student) }));
  const unknown = unknownTokens(template, TOKENS);
  const missing = drafts.filter((draft) => draft.missing.length > 0);

  const matches = useMemo(() => friendsOfStudents(students, friendNames, payers), [students, friendNames, payers]);
  const unlinked = students.filter((student) => !student.kakaoName).length;

  const toggle = (id: number) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  // "모두 선택" among everybody takes the students only: friends can be family, so they are ticked one by one or under
  // their own filter.
  const selectable = visible.filter((student) => student.kakaoName && (picked || condition === "guest" || student.id > 0));
  const careable = receivers.filter((student) => student.id > 0 && student.veteran === null);
  const payerOfGuest = useMemo(() => new Map(guests.map((guest) => [guest.id, findPayer(guest.kakaoName!, payers)?.how ?? null])), [guests, payers]);
  const guestKind = (id: number) => {
    const how = payerOfGuest.get(id);
    return how === "sure" ? "sure" : how ? "other" : "none";
  };
  const allSelected = selectable.length > 0 && selectable.every((student) => selected.has(student.id));
  /** Friends ticked one by one stay ticked either way. */
  const selectAll = () => {
    const ids = new Set(selectable.map((student) => student.id));
    const others = receivers.map((student) => student.id).filter((id) => !ids.has(id));
    setSelected(new Set(allSelected ? others : [...others, ...ids]));
  };

  const changeTemplate = async (text: string) => {
    if (ai.pending) return false; // the AI's text is about to take its place
    const count = Object.keys(edited).length;
    if (count > 0 && !(await ask({ title: "문구를 바꿀까요?", body: `${count}명에게 따로 고쳐 쓴 문구는 사라집니다.`, yes: "바꾸기" }))) return false;
    setEdited({});
    setTemplate(text);
    return true;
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
    // Written for those students; one changed by hand stays.
    if (aiTexts.includes(template) || Object.values(FIRST_TEXT).includes(template)) setTemplate(DEFAULT_TEXT);
    setSelected(new Set());
  };
  const closePicked = () => {
    setPicked(null);
    setToTick(new Set());
    setSelected(new Set());
  };
  /** Shows only these people, all of them checked. */
  const openPicked = (groupId: number | null, title: string, names: string[]) => {
    if (reason) {
      closeGroup();
      setTemplate(DEFAULT_TEXT); // the text was about those students' courses
    }
    setQuery("");
    setSemester("");
    setLecture("");
    setCondition("all");
    setEdited({});
    setSelected(new Set());
    setPicked({ groupId, title, names: new Set(names), from: null });
    setToTick(new Set(names));
  };
  const openFriendGroup = async (next: (typeof friendGroups)[number]) => {
    if (picked?.groupId === next.id) return closePicked();
    const count = Object.keys(edited).length;
    if (count > 0 && !(await ask({ title: "받는 사람을 바꿀까요?", body: `${count}명에게 따로 고쳐 쓴 문구는 사라집니다.`, yes: "바꾸기" }))) return;
    openPicked(next.id, next.name, next.names);
  };
  usePick((pick) => openPicked(pick.groupId, pick.title, pick.friends.map((friend) => friend.name)));
  /** Shows a reason's students with everybody checked who can get a message and gets or got none today. */
  const openGroup = async (next: Group) => {
    if (next.reason === reason) return closeGroup();
    const known = [DEFAULT_TEXT, "", ...aiTexts, ...Object.values(FIRST_TEXT), ...templates.map((item) => item.text)].includes(template);
    if ((!known || Object.keys(edited).length > 0) && !(await ask({ title: "문구를 바꿀까요?", body: "쓰고 있던 문구가 사라지고, 이 학생들에게 맞는 문구로 바뀝니다.", yes: "바꾸기" }))) return;
    const ids = new Set(next.students.map((student) => student.id));
    setQuery("");
    setSemester("");
    setLecture("");
    setCondition("all");
    setPicked(null);
    setToTick(new Set());
    setReason(next.reason);
    setSelected(new Set(students.filter((student) => ids.has(student.id) && student.kakaoName && !student.busy).map((student) => student.id)));
    setEdited({});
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
      const result = await draftText(reason, wish, template);
      if (result.ok) setArrivedText({ reason, text: result.text, before: template });
      return result;
    });
  };
  const insertToken = (token: string) => {
    const el = textRef.current;
    const start = el?.selectionStart ?? template.length;
    changeTemplate(template.slice(0, start) + token + template.slice(el?.selectionEnd ?? start));
  };

  const saveName = () => {
    if (!editing) return;
    run(
      () => linkStudents([{ studentId: editing.id, kakaoName: editing.name }]),
      () => setEditing(null),
    );
  };

  const send = async () => {
    for (const { student, text } of drafts) {
      const word = dayWordProblem(template, text, matchesOf(student), today);
      if (word && !(await ask({ title: "날짜 표현을 확인해 주세요", body: `${student.name}님 문구에 ‘${word}’라고 적혀 있는데, 시험이나 수업 날짜와 맞지 않습니다.`, yes: "그대로 보내기", no: "고치기" }))) return;
      if (word) break; // once is enough
    }
    const form = new FormData();
    form.set("people", JSON.stringify(drafts.map(({ student, text }) => ({ studentId: student.id, text }))));
    if (imageFirst) form.set("imageFirst", "on");
    files.forEach((file) => form.append("files", file));
    run(
      () => createStudentJob(form),
      (result) => {
        // This page stays alive in the background: left selected, the same people could be messaged again by mistake.
        closeGroup();
        closePicked();
        setEdited({});
        setFiles([]);
        router.push(`/jobs?send=${result.id}`);
      },
    );
  };
  const problem =
    drafts.length === 0
      ? "왼쪽에서 받는 사람을 골라 주세요."
      : unknown.length > 0
        ? `채울 수 없는 표시가 있습니다: ${unknown.join(" ")}`
        : careBroken(template)
          ? "{올케어반 시작}과 {올케어반 끝}을 짝을 맞춰 넣어 주세요."
        : missing.length > 0
          ? `${missing[0].student.name}님은 ${missing[0].missing.join(" ")}에 넣을 정보가 없습니다. 그 사람을 빼거나 문구를 고쳐 주세요.`
          : drafts.some((draft) => !draft.text.trim()) && (files.length === 0 || template.trim() !== "")
            ? template.trim()
              ? "문구가 비어 있는 학생이 있습니다. 올케어반만 받는 문구라면 올케어반이 아닌 학생을 빼 주세요."
              : "문구나 파일을 넣어 주세요."
            : null;

  return (
    <div>
      {sheet}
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
              <div className="flex items-center gap-2">
                <p className="mr-auto min-w-0 truncate text-[17px] font-bold">
                  {friendGroups.find((item) => item.id === picked.groupId)?.name ?? picked.title} <span className="text-accent">{picked.names.size}명</span>
                </p>
                <button type="button" className="btn px-3 py-1.5 text-sm" disabled={pending} onClick={closePicked}>
                  모두 보기
                </button>
              </div>
              {toTick.size > 0 && <p className="mt-1.5 text-sm text-danger">{toTick.size}명은 카톡 친구 목록에 없어서 빠졌어요.</p>}
              {busyReceivers.length > 0 && (
                <p className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-warn">
                  오늘 이미 보냈거나 보낼 사람이 {busyReceivers.length}명 있어요.
                  <button type="button" className="font-medium underline underline-offset-2" onClick={() => busyReceivers.forEach((student) => toggle(student.id))}>
                    빼기
                  </button>
                </p>
              )}
            </div>
          )}
          <input className="input" type="search" placeholder="이름이나 아이디로 찾기" aria-label="학생 찾기" value={query} onChange={(event) => setQuery(event.target.value)} />
          <div className={picked ? "hidden" : "mt-2 grid grid-cols-2 gap-2"}>
            <select
              className="input"
              aria-label="학기"
              value={semester}
              onChange={(event) => {
                setSemester(event.target.value);
                setLecture("");
              }}
            >
              <option value="">모든 학기</option>
              {semesters.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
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
          {friendGroups.length > 0 && !group && (
            <div className="mt-3 flex max-h-24 flex-wrap items-center gap-1.5 overflow-y-auto" role="group" aria-label="그룹">
              <span className="mr-1 text-sm text-muted">그룹</span>
              {friendGroups.map((item) => (
                <button key={item.id} type="button" className="chip" aria-pressed={picked?.groupId === item.id} disabled={pending} onClick={() => openFriendGroup(item)}>
                  {item.name} {new Set(item.names).size}
                </button>
              ))}
            </div>
          )}
          <div className={picked ? "hidden" : "mt-3 flex flex-wrap gap-1.5"} role="group" aria-label="조건">
            {Object.entries(CONDITIONS).map(([key, { label }]) => (
              <button key={key} type="button" className="chip" aria-pressed={condition === key} onClick={() => setCondition(key as Condition)}>
                {label}
              </button>
            ))}
          </div>

          {unlinked > 0 && !picked && (
            <div className="mt-4 rounded-2xl bg-warn-soft px-4 py-3.5 text-[15px] text-warn">
              <p className="font-medium">{unlinked}명은 카톡 이름을 몰라 아직 보낼 수 없어요</p>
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

          <label className="mt-4 flex min-h-11 cursor-pointer items-center gap-3 px-2 text-[15px] font-medium">
            <input
              type="checkbox"
              className="check"
              disabled={selectable.length === 0}
              checked={allSelected}
              onChange={selectAll}
            />
            {condition === "all" && guests.length > 0 && !group && !picked ? "학생 모두 선택" : "모두 선택"}
            <span className="ml-auto text-sm font-normal text-muted">
              {visible.length}명 중 <strong className="text-accent">{receivers.length}명</strong>
            </span>
          </label>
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
          <ul className="max-h-[calc(100vh-25rem)] min-h-72 overflow-y-auto">
            {visible.map((student) => {
              const checked = selected.has(student.id) && student.kakaoName !== null;
              return (
                <li key={student.id} className={`rounded-2xl px-2 py-3 ${checked ? "bg-accent-soft" : "hover:bg-fill"}`}>
                  <div className="flex items-start gap-3">
                    <label className={`flex min-w-0 flex-1 items-start gap-3 ${student.kakaoName ? "cursor-pointer" : ""}`}>
                      <input type="checkbox" className="check mt-0.5" disabled={!student.kakaoName} checked={checked} onChange={() => toggle(student.id)} />
                      <span className="min-w-0">
                        <span className="block text-base font-bold">
                          {student.id > 0 ? student.name : student.kakaoName} <span className="text-sm font-normal text-muted">{student.loginId}</span>
                          {student.busy && <span className="tag ml-1.5 bg-fill-strong text-body">{student.busy}</span>}
                        </span>
                        {student.id < 0 && (
                          <span className="mt-0.5 block text-sm text-muted">
                            {{ sure: "SD에서 결제한 학생인데 지금 듣는 과목과 이어지지 않았어요", none: "카톡 친구 · 과목이나 시험 정보는 없어요", other: "SD에 이름이 비슷한 학생이 있어요. 같은 사람인지 봐 주세요" }[guestKind(student.id)]}
                          </span>
                        )}
                        {coursesOf.get(student.id)!.map((course) => (
                          <span key={course.id} className="mt-0.5 block text-sm text-body">
                            {course.lecture} {course.progress === null ? "" : `${Math.round(course.progress * 10) / 10}%`}
                            <span className="text-muted">
                              {" "}
                              {(() => {
                                const note = student.weekNotes[course.id];
                                const when = (num: number | null | undefined, dates: string | null | undefined) => {
                                  const parts = [num ? `${num}주차` : "", dates ?? ""].filter(Boolean);
                                  return parts.length ? `(${parts.join(" ")})` : "";
                                };
                                const parts = [
                                  course.status === "004002" ? "" : course.statusName, // 수강 중, the usual one, says nothing
                                  `중간${when(note?.midWeek, note?.midDates)} ${course.midTaken ? "응시" : "미응시"}`,
                                  `기말${when(note?.finalWeek, note?.finalDates)} ${course.finalTaken ? "응시" : "미응시"}`,
                                  note?.missed.length ? `미수강 ${note.missed.join("·")}주차` : "",
                                ].filter(Boolean);
                                return `· ${parts.join(" · ")}`;
                              })()}
                            </span>
                            {notes?.get(student.id)?.[course.id] && <strong className="font-medium text-accent"> · {notes.get(student.id)![course.id]}</strong>}
                          </span>
                        ))}
                      </span>
                    </label>
                    {student.id < 0 && <span className="tag shrink-0 bg-fill-strong text-body">{{ sure: "SD 결제 학생", none: "SD 회원 아님", other: "확인 필요" }[guestKind(student.id)]}</span>}
                    <div className={student.id < 0 ? "hidden" : "flex shrink-0 flex-col items-end gap-1.5"}>
                      <button
                        type="button"
                        className={`tag max-w-36 truncate ${student.kakaoName ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn"}`}
                        title="카톡 이름 바꾸기"
                        onClick={() => setEditing({ id: student.id, name: student.kakaoName ?? student.name })}
                      >
                        {student.kakaoName ? (student.kakaoName === student.name ? "카톡 연결됨" : `카톡 ${student.kakaoName}`) : "카톡 이름 넣기"}
                      </button>
                      {student.veteran === null ? (
                        <button
                          type="button"
                          className={`text-xs underline-offset-2 hover:underline ${student.allCare ? "font-bold text-accent" : "text-muted"}`}
                          disabled={pending}
                          aria-pressed={student.allCare}
                          onClick={() => markAllCare([student.id], !student.allCare)}
                        >
                          {student.allCare ? "올케어반" : "올케어반 아님"}
                        </button>
                      ) : (
                        <span className={`text-xs ${student.allCare ? "font-bold text-accent" : "text-muted"}`} title="SD 회원정보의 보훈대상 여부로 정해집니다">
                          {student.veteran ? "보훈 · 올케어반 아님" : "올케어반"}
                        </span>
                      )}
                      <button
                        type="button"
                        className="text-xs text-muted underline-offset-2 hover:underline"
                        disabled={pending}
                        aria-pressed={student.autoOff}
                        onClick={() => run(() => setAutoOff(student.id, !student.autoOff))}
                      >
                        {student.autoOff ? "자동발송 안 받음" : "자동발송 받음"}
                      </button>
                    </div>
                  </div>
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
          <p className="mb-2 text-[15px] font-bold">문구 불러오기</p>
          <div className="mb-3 flex flex-wrap gap-1.5">
            {templates.map((item) => (
              <button key={item.label} type="button" className="chip" onClick={async () => (await changeTemplate(item.text)) && setWritten(null)}>
                {item.label}
              </button>
            ))}
          </div>
          {group && (
            <div className="mb-3 rounded-2xl bg-accent-soft p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                {written ? (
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
          <textarea
            ref={textRef}
            readOnly={ai.pending}
            className="input min-h-52 leading-relaxed"
            aria-label="문구"
            maxLength={3000}
            value={template}
            onChange={(event) => changeTemplate(event.target.value)}
          />
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
            <span className="text-muted">자동으로 채우기</span>
            {TOKENS.map((token) => (
              <button key={token} type="button" className="font-medium text-accent underline-offset-2 hover:underline" onClick={() => insertToken(token)}>
                {token.slice(1, -1)}
              </button>
            ))}
            <button type="button" className="font-medium text-accent underline-offset-2 hover:underline" onClick={() => insertToken(`${CARE_START}\n\n${CARE_END}`)}>
              올케어반만 받는 부분
            </button>
          </div>
          <div className="mt-3">
            <AttachmentsField files={files} onChange={setFiles} />
            {files.length > 0 && (
              <label className="mt-3 flex items-center gap-3 text-[15px]">
                <input type="checkbox" className="check" checked={imageFirst} onChange={(event) => setImageFirst(event.target.checked)} />
                문구보다 먼저 보내기
              </label>
            )}
          </div>

          <p className="mt-5 mb-2 text-[15px] font-bold">이렇게 보내요</p>
          <ul className="max-h-80 min-h-36 space-y-4 overflow-y-auto rounded-2xl bg-chat p-4">
            {drafts.map(({ student, text }) => (
              <li key={student.id} className="flex flex-col items-end">
                <p className="mb-1 text-xs text-[#3b4a57]">
                  {student.kakaoName}
                  {edited[student.id] !== undefined && (
                    <>
                      {" · 따로 고침 "}
                      <button
                        type="button"
                        className="underline"
                        onClick={() => {
                          const rest = { ...edited };
                          delete rest[student.id];
                          setEdited(rest);
                        }}
                      >
                        되돌리기
                      </button>
                    </>
                  )}
                </p>
                {leftOut(student).length > 0 && <p className="mb-1 text-xs text-danger">날짜가 달라 이 문구에 없는 과목: {leftOut(student).join(", ")}</p>}
                {writing === student.id && !ai.pending ? (
                  <textarea
                    className="min-h-32 w-full rounded-2xl bg-surface p-3.5 text-[15px] leading-relaxed outline-2 outline-accent"
                    aria-label={`${student.name}에게 보낼 문구`}
                    autoFocus
                    maxLength={3000}
                    value={text}
                    onChange={(event) => setEdited({ ...edited, [student.id]: event.target.value })}
                    onBlur={() => setWriting(null)}
                  />
                ) : (
                  <button
                    type="button"
                    title="눌러서 이 학생 문구만 고치기"
                    disabled={ai.pending}
                    className="max-w-[90%] rounded-2xl rounded-tr-md bg-kakao px-3.5 py-2.5 text-left text-[15px] leading-relaxed break-words whitespace-pre-wrap text-kakao-ink"
                    onClick={() => setWriting(student.id)}
                  >
                    {text || "(문구 없음)"}
                  </button>
                )}
              </li>
            ))}
            {drafts.length === 0 && <li className="py-9 text-center text-sm text-[#3b4a57]">사람을 고르면 받는 모습 그대로 보여드려요.</li>}
          </ul>

          <button type="button" className="btn btn-primary btn-big mt-4" disabled={pending || problem !== null} onClick={send}>
            {pending ? "준비하고 있어요" : drafts.length > 0 ? `${drafts.length}명에게 보내기` : "보내기"}
          </button>
          <p className="mt-2.5 text-center text-sm text-muted">{problem ?? "다음 화면에서 한 번 더 확인하고 보내요."}</p>
        </section>
      </div>
    </div>
  );
}
