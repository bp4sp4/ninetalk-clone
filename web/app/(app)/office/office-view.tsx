"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { NoticeBar } from "@/components/notice-bar";
import { PickedOutside } from "@/components/picked-outside";
import { useAction } from "@/components/use-action";
import { ALIKE, LEAD_KINDS, numberOf, type Lead, type LeadKind, type LeadMatch, type QuickCheck } from "@/lib/leads";
import { findNewFriends, reloadLeads, saveLeadLinks } from "@/lib/office-actions";
import { putPick, useSent } from "@/lib/pick";
import { FindFriendsCard, useFinding, type Finding } from "./find-friends";
import { QuickCheckSheet } from "./quick-check";

export type Person = Lead & { key: string; match: LeadMatch; /** Of the linked friend. */ friendId: number | null; /** Tied by itself, because name and number are the same. */ auto: boolean; /** Why not to write again without a look. */ busy: string | null };

type Show = "all" | "linked" | "check" | "none" | "today";
const PAGE_SIZE = 100;
const SHOWN_FRIENDS = 30;

const showOf = ({ match }: Person): Exclude<Show, "all" | "today"> => (match.state === "linked" ? "linked" : match.state === "none" ? "none" : "check");
const dayLabel = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8))}`;

/** Which friend somebody is: the likely ones first, or any other by search. */
function FriendSheet({ person, friendNames, taken, onChoose, onClose }: { person: Person; friendNames: string[]; taken: ReadonlySet<string>; onChoose: (kakaoName: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { match } = person;
  const candidates = match.state === "maybe" ? match.candidates : [];
  // Nobody to offer: friends of the same name, whatever their number.
  const [query, setQuery] = useState(() => (candidates.length === 0 && match.state !== "linked" && friendNames.some((name) => name.includes(person.name)) ? person.name : ""));
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  const wanted = query.replace(/\s/g, "").toLowerCase();
  const found = wanted ? friendNames.filter((name) => name.replace(/\s/g, "").toLowerCase().includes(wanted)) : [];
  const option = (kakaoName: string, note: string) => (
    <li key={kakaoName}>
      <button type="button" className="flex w-full flex-col rounded-xl bg-fill px-4 py-2.5 text-left hover:bg-fill-strong disabled:opacity-40" disabled={taken.has(kakaoName)} onClick={() => onChoose(kakaoName)}>
        <span className="font-medium">{kakaoName}</span>
        <span className="text-sm text-muted">{taken.has(kakaoName) ? "이미 다른 사람과 연결되어 있어요" : note}</span>
      </button>
    </li>
  );
  return (
    <dialog ref={ref} className="sheet" aria-label="카톡 친구 고르기" onCancel={(event) => (event.preventDefault(), onClose())}>
      <h2 className="text-xl font-bold">어느 카톡 친구인가요?</h2>
      <p className="mt-1 text-[15px] text-body">
        오피스: <b>{person.name}</b> {person.last4 ? `(번호 ${numberOf(person)})` : "(번호 없음)"}
      </p>
      {match.state === "maybe" && match.lost && <p className="mt-2 text-sm text-warn">전에 연결한 ‘{match.lost}’은(는) {friendNames.includes(match.lost) ? "친구 목록에 다시 들어왔거나 같은 이름이 또 있어요. 다른 사람일 수 있으니 확인해 주세요." : "지금 카톡 친구 목록에 없어요. 카톡 이름이 바뀌었을 수 있어요."}</p>}
      {match.state === "linked" && <p className="mt-2 text-sm">지금은 ‘{match.kakaoName}’과 연결되어 있어요.</p>}
      {candidates.length > 0 && <ul className="mt-4 space-y-1.5">{candidates.map(({ kakaoName, alike }) => option(kakaoName, ALIKE[alike]))}</ul>}
      <label className="mt-4 block text-sm font-medium">
        {candidates.length > 0 ? "이 중에 없으면 직접 찾기" : "카톡 이름으로 찾기"}
        <input className="input mt-1.5 font-normal" placeholder="카톡 친구 이름" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {wanted && (
        <ul className="mt-2 max-h-56 space-y-1.5 overflow-y-auto">
          {found.slice(0, SHOWN_FRIENDS).map((name) => option(name, "이 친구로 연결"))}
          {found.length === 0 && <li className="px-1 text-sm text-muted">그런 이름의 카톡 친구가 없어요.</li>}
          {found.length > SHOWN_FRIENDS && <li className="px-1 text-sm text-muted">{found.length - SHOWN_FRIENDS}명이 더 있어요. 이름을 더 적어 주세요.</li>}
        </ul>
      )}
      <div className="mt-5 flex gap-2">
        {match.state === "linked" && (
          <button type="button" className="btn text-danger" onClick={() => onChoose("")}>
            연결 풀기
          </button>
        )}
        <button type="button" className="btn ml-auto" onClick={onClose}>
          닫기
        </button>
      </div>
    </dialog>
  );
}

export function OfficeView({ people, checks, friendNames, received, problem, finding: findingAtStart, today, writePage }: { people: Person[]; checks: (Omit<QuickCheck, "index"> & { key: string })[]; friendNames: string[]; /** When the list came. */ received: string; problem: string; finding: Finding; today: string; writePage: "/students" | "/compose" }) {
  const router = useRouter();
  const { pending, notice, setNotice, run } = useAction();
  const { finding, started, close } = useFinding(findingAtStart);
  const [show, setShow] = useState<Show>("all");
  const [wantedKind, setKind] = useState<LeadKind | null>(null);
  const [wantedStatus, setStatus] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [visible, setVisible] = useState(PAGE_SIZE);
  /** Friend ids. */
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [checking, setChecking] = useState(false);
  const [choosing, setChoosing] = useState<string | null>(null);
  useSent(() => setSelected(new Set()));

  const isToday = (person: Person) => person.rows.some((row) => row.next === today);
  const count = { all: people.length, linked: 0, check: 0, none: 0, today: people.filter(isToday).length };
  for (const person of people) count[showOf(person)]++;
  const byKey = new Map(people.map((person) => [person.key, person]));
  const tied = people.filter((person) => person.auto).length;

  // After a new list nobody may have what was chosen: its chip is gone then, so it must not hide everybody.
  const kind = wantedKind !== null && people.some((person) => person.rows.some((row) => row.kind === wantedKind)) ? wantedKind : null;
  const ofKind = (person: Person) => (kind ? person.rows.filter((row) => row.kind === kind) : person.rows);
  const inKind = people.filter((person) => ofKind(person).length > 0);
  const statuses = new Map<string, number>();
  for (const person of inKind) for (const name of new Set(ofKind(person).map((row) => row.status))) statuses.set(name, (statuses.get(name) ?? 0) + 1);
  const status = wantedStatus !== null && statuses.has(wantedStatus) ? wantedStatus : null;
  const wanted = useDeferredValue(query).replace(/\s/g, "").toLowerCase();
  const shown = inKind
    .filter((person) => show === "all" || (show === "today" ? isToday(person) : showOf(person) === show))
    .filter((person) => !status || ofKind(person).some((row) => row.status === status))
    .filter((person) => !wanted || [person.name, numberOf(person), person.match.state === "linked" ? person.match.kakaoName : ""].some((text) => text.replace(/\s/g, "").toLowerCase().includes(wanted)))
    .sort((a, b) => Number(isToday(b)) - Number(isToday(a))); // stable: otherwise the latest first, as the office sends them
  const linkedNames = useMemo(() => new Set(people.flatMap(({ match }) => (match.state === "linked" ? [match.kakaoName] : []))), [people]);

  const picked = people.filter((person) => person.friendId !== null && selected.has(person.friendId));
  const onPage = new Set(shown.map((person) => person.key));
  const outside = picked.filter((person) => !onPage.has(person.key));
  const selectable = shown.filter((person) => person.friendId !== null);
  const allTicked = selectable.length > 0 && selectable.every((person) => selected.has(person.friendId!));
  const tick = (ids: number[], on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      for (const id of ids) if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const view = (next: () => void) => {
    next();
    setVisible(PAGE_SIZE);
  };
  const write = () => {
    putPick({ groupId: null, title: "오피스 내 담당", friends: picked.flatMap(({ friendId, match }) => (match.state === "linked" ? [{ id: friendId!, name: match.kakaoName }] : [])) });
    router.push(writePage);
  };
  const chosen = choosing === null ? undefined : people.find((person) => person.key === choosing);
  const chip = (key: string, label: string, on: boolean, choose: () => void) => (
    <button key={key} type="button" className="chip" aria-pressed={on} onClick={() => view(choose)}>
      {label}
    </button>
  );

  return (
    <div>
      {checking && (
        <QuickCheckSheet
          checks={checks.flatMap(({ key, ...check }) => {
            const person = byKey.get(key);
            return person ? [{ ...check, person }] : [];
          })}
          pending={pending}
          error={notice?.tone === "error" ? notice.text : null}
          onClose={() => {
            setChecking(false);
            setNotice(null);
          }}
          onLink={(links) => run(() => saveLeadLinks(links), () => setChecking(false))}
        />
      )}
      {chosen && (
        <FriendSheet
          key={chosen.key}
          person={chosen}
          friendNames={friendNames}
          taken={new Set([...linkedNames].filter((name) => chosen.match.state !== "linked" || name !== chosen.match.kakaoName))}
          onClose={() => setChoosing(null)}
          onChoose={(kakaoName) => {
            setChoosing(null);
            if (chosen.friendId !== null) tick([chosen.friendId], false);
            run(() => saveLeadLinks([{ rowId: chosen.key, kakaoName }]));
          }}
        />
      )}
      <NoticeBar notice={notice} onClose={() => setNotice(null)} />
      <div className="space-y-4 pb-24">
        {problem && !notice && <p className="rounded-2xl bg-warn-soft px-4 py-3 text-[15px] text-warn">{problem} 아래는 전에 받은 목록입니다.</p>}

        {friendNames.length === 0 ? (
          <section className="card flex flex-wrap items-center gap-3 p-5">
            <p className="mr-auto text-[15px]">카톡 친구를 먼저 불러와야 같은 사람인지 확인할 수 있어요.</p>
            <Link href="/friends/import" className="btn btn-kakao">
              카카오톡에서 불러오기
            </Link>
          </section>
        ) : (
          <>
          <FindFriendsCard finding={finding} pending={pending} run={run} started={started} close={close} />
          {checks.length > 0 && (
            <section className="card flex flex-wrap items-center gap-3 p-5" aria-label="같은 카톡 확인">
              <div className="mr-auto min-w-0">
                <p className="text-[17px] font-bold">한 번 봐 주셔야 할 사람이 {checks.length}명 있어요</p>
                <p className="mt-0.5 text-sm text-muted">카톡 이름에 번호가 없거나 비슷한 친구가 여럿이라 자동으로 연결하지 못했어요.</p>
              </div>
              <button type="button" className="btn btn-primary" disabled={pending} onClick={() => (setNotice(null), setChecking(true))}>
                한꺼번에 확인하기
              </button>
            </section>
          )}
          </>
        )}

        <section className="card p-5" aria-label="내 담당">
          <div className="flex flex-wrap items-center gap-2">
            <input className="input max-w-xs" type="search" aria-label="내 담당에서 찾기" placeholder="이름, 번호, 카톡 이름" value={query} onChange={(event) => view(() => setQuery(event.target.value))} />
            <p className="ml-auto text-sm text-muted">{received}에 받음</p>
            <button type="button" className="btn" disabled={pending} onClick={() => run(reloadLeads)}>
              {pending ? "처리 중…" : "새로 불러오기"}
            </button>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="카톡 연결 상태">
            {chip("all", `전체 ${count.all}`, show === "all", () => setShow("all"))}
            {(count.today > 0 || show === "today") && chip("today", `오늘 연락 ${count.today}`, show === "today", () => setShow("today"))}
            {chip("linked", `카톡 확인됨 ${count.linked}`, show === "linked", () => setShow("linked"))}
            {chip("check", `확인 필요 ${count.check}`, show === "check", () => setShow("check"))}
            {chip("none", `카톡에 없음 ${count.none}`, show === "none", () => setShow("none"))}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="과정">
            {chip("every", "모든 과정", kind === null, () => (setKind(null), setStatus(null)))}
            {(Object.keys(LEAD_KINDS) as LeadKind[]).filter((key) => people.some((person) => person.rows.some((row) => row.kind === key))).map((key) => chip(key, LEAD_KINDS[key], kind === key, () => (setKind(key), setStatus(null))))}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="상담 상태">
            {[...statuses].sort((a, b) => b[1] - a[1]).map(([name, number]) => chip(name, `${name} ${number}`, status === name, () => setStatus(status === name ? null : name)))}
          </div>

          {tied > 0 && <p className="mt-3 text-sm text-body">이름과 번호가 같은 {tied}명은 카톡 친구와 자동으로 연결했어요. 다른 사람이면 ‘바꾸기’에서 고쳐 주세요.</p>}
          <PickedOutside people={outside.map(({ friendId, name }) => ({ id: friendId!, name }))} onRemove={(ids) => tick(ids, false)} />
          <label className="mt-4 flex min-h-11 items-center gap-3 border-b border-border px-2 text-[15px]">
            <input type="checkbox" className="check" checked={allTicked} disabled={selectable.length === 0} onChange={() => tick(selectable.map((person) => person.friendId!), !allTicked)} />
            이 목록에서 카톡이 확인된 {selectable.length}명 모두 선택
          </label>
          <ul>
            {shown.slice(0, visible).map((person) => {
              const { match } = person;
              const next = person.rows.flatMap((row) => row.next ?? []).sort();
              const plan = next.find((day) => day >= today) ?? next.at(-1);
              return (
                <li key={person.key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-2 py-3">
                  <label className="flex min-w-0 flex-1 basis-72 items-center gap-3">
                    <input type="checkbox" className="check" disabled={person.friendId === null} checked={person.friendId !== null && selected.has(person.friendId)} onChange={(event) => tick([person.friendId!], event.target.checked)} />
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <b className="text-base">{person.name}</b>
                        {person.last4 && <span className="text-sm text-muted">{numberOf(person)}</span>}
                        {plan && <span className={`tag ${plan === today ? "bg-accent text-white" : "bg-fill text-body"}`}>{plan === today ? "오늘 연락" : plan < today ? `${dayLabel(plan)} 연락일 지남` : `${dayLabel(plan)} 연락`}</span>}
                        {person.busy && <span className="tag bg-warn-soft text-warn">{person.busy}</span>}
                        {!person.agreed && <span className="tag bg-fill text-muted">광고 수신 동의 기록 없음</span>}
                      </span>
                      <span className="mt-0.5 block text-sm text-body">{person.rows.map((row) => `${LEAD_KINDS[row.kind]} ${row.status}`).join(" · ")}</span>
                    </span>
                  </label>
                  <span className="flex min-w-0 items-center gap-2">
                    {match.state === "linked" ? (
                      <span className="truncate text-sm text-ok">✓ {match.kakaoName}</span>
                    ) : (
                      <span className="text-sm text-muted">{match.state !== "maybe" ? "카톡에 없음" : match.lost ? "연결을 다시 확인해 주세요" : `비슷한 친구 ${match.candidates.length}명`}</span>
                    )}
                    {match.state !== "linked" && person.last4 && friendNames.length > 0 && (
                      <button type="button" className="btn min-h-9 px-3 text-sm" aria-label={`${person.name} 카톡에서 찾기`} disabled={pending || finding.on} onClick={() => run(() => findNewFriends(person.key), started)}>
                        카톡에서 찾기
                      </button>
                    )}
                    <button type="button" className="btn min-h-9 px-3 text-sm" aria-label={`${person.name} 카톡 친구 ${match.state === "linked" ? "바꾸기" : "고르기"}`} disabled={pending || friendNames.length === 0} onClick={() => setChoosing(person.key)}>
                      {match.state === "linked" ? "바꾸기" : match.state === "maybe" ? "확인하기" : "직접 고르기"}
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
          {shown.length === 0 && <p className="py-10 text-center text-[15px] text-muted">{people.length === 0 ? "오피스 워크스페이스에 내 담당이 없어요." : "여기에 맞는 사람이 없어요."}</p>}
          {shown.length > visible && (
            <button type="button" className="btn mt-4 w-full" onClick={() => setVisible((current) => current + PAGE_SIZE)}>
              더 보기 ({shown.length - visible}명 남음)
            </button>
          )}
        </section>

        {picked.length > 0 && (
          <div className="sticky bottom-4 z-10">
            <button type="button" className="btn btn-primary btn-big shadow-lg" onClick={write}>
              고른 {picked.length}명에게 카톡 쓰기
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
