"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { FilterMenu } from "@/components/filter-menu";
import { NoticeBar } from "@/components/notice-bar";
import { PickedOutside } from "@/components/picked-outside";
import { useAction } from "@/components/use-action";
import { ALIKE, LEAD_KINDS, numberOf, type FindResult, type Lead, type LeadKind, type LeadMatch, type QuickCheck } from "@/lib/leads";
import { closeFindNote, findNewFriends, reloadLeads, saveLeadLinks, saveMemo, stopFinding, syncLeads } from "@/lib/office-actions";
import { putPick, useLook, useSent } from "@/lib/pick";
import { FindPanel, useFinding, type Finding } from "./find-friends";
import { MemoSheet } from "./memo-sheet";
import { QuickCheckSheet } from "./quick-check";

export type Person = Lead & { key: string; match: LeadMatch; /** Of the linked friend. */ friendId: number | null; /** Tied by itself, because name and number are the same. */ auto: boolean; /** Why not to write again without a look. */ busy: string | null };

/** The three lists: write to them, look at them, or they are not in KakaoTalk yet. */
type Show = "linked" | "check" | "none";
const TABS: Record<Show, { label: string; columns: string; grid: string; empty: string }> = {
  linked: { label: "카톡 연결됨", columns: "연결된 카톡 친구", grid: "lg:grid-cols-[minmax(8.75rem,1.3fr)_minmax(0,1.4fr)_5.5rem_minmax(0,1.5fr)_3.5rem]", empty: "아직 카톡 친구와 연결된 사람이 없어요." },
  check: { label: "확인 필요", columns: "비슷한 카톡 친구", grid: "lg:grid-cols-[minmax(8.75rem,1.3fr)_minmax(0,1.4fr)_5.5rem_minmax(0,1.5fr)_5.5rem]", empty: "확인할 사람이 없어요." },
  none: { label: "카톡에 없음", columns: "", grid: "lg:grid-cols-[minmax(8.75rem,1.3fr)_minmax(0,1.4fr)_5.5rem_13.5rem]", empty: "모두 카톡 친구에 있어요." },
};
const PAGE_SIZE = 100;
const SHOWN_FRIENDS = 30;

const showOf = ({ match }: Person): Show => (match.state === "linked" ? "linked" : match.state === "none" ? "none" : "check");
const dayLabel = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8))}`;

/** Which friend somebody is: the likely ones first, or any other by search. */
function FriendSheet({ person, friendNames, taken, onChoose, onFind, onClose }: { person: Person; friendNames: string[]; taken: ReadonlySet<string>; onChoose: (kakaoName: string) => void; /** Looks this one person up in KakaoTalk. */ onFind: (() => void) | null; onClose: () => void }) {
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
      <button type="button" className="flex w-full items-center gap-3 rounded-xl bg-fill px-4 py-2.5 text-left hover:bg-fill-strong disabled:opacity-40" disabled={taken.has(kakaoName)} onClick={() => onChoose(kakaoName)}>
        <span className="min-w-0 flex-1">
          <span className="block font-medium break-words">{kakaoName}</span>
          <span className="block text-sm text-muted">{taken.has(kakaoName) ? "이미 다른 사람과 연결되어 있어요" : note}</span>
        </span>
        {!taken.has(kakaoName) && <span className="shrink-0 text-sm font-bold text-accent">이 사람 맞아요</span>}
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
          {found.slice(0, SHOWN_FRIENDS).map((name) => option(name, "누르면 연결돼요"))}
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
        {match.state !== "linked" && onFind && (
          <button type="button" className="btn" onClick={onFind}>
            카톡에서 찾기
          </button>
        )}
        <button type="button" className="btn ml-auto" onClick={onClose}>
          닫기
        </button>
      </div>
    </dialog>
  );
}

export function OfficeView({ people, checks, friendNames, received, problem, finding: findingAtStart, result, today, writePage }: { people: Person[]; checks: (Omit<QuickCheck, "index"> & { key: string })[]; friendNames: string[]; /** When the list came. */ received: string; problem: string; finding: Finding; result: FindResult | null; today: string; writePage: "/students" | "/compose" }) {
  const router = useRouter();
  const { pending, notice, setNotice, run } = useAction();
  const { finding, started, close } = useFinding(findingAtStart);
  const [show, setShow] = useState<Show>(() => (["linked", "check", "none"] as const).find((tab) => people.some((person) => showOf(person) === tab)) ?? "linked");
  const [onlyToday, setOnlyToday] = useState(false);
  // Several of each can be chosen; any of them is enough.
  const [wantedKinds, setKinds] = useState<LeadKind[]>([]);
  const [wantedStatuses, setStatuses] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [visible, setVisible] = useState(PAGE_SIZE);
  /** Row ids: of each person ticked all they had then, so a new application of theirs does not lose the tick. */
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [writingMemo, setWritingMemo] = useState(false);
  const [checking, setChecking] = useState(false);
  const [choosing, setChoosing] = useState<string | null>(null);
  useSent(() => setSelected(new Set()));
  // Back from the office: what was changed there is shown here.
  useEffect(() => {
    const sync = () => void syncLeads().catch(() => {});
    window.addEventListener("focus", sync);
    return () => window.removeEventListener("focus", sync);
  }, []);

  const isToday = (person: Person) => person.rows.some((row) => row.next === today);
  const todays = people.filter(isToday).length;
  const byKey = new Map(people.map((person) => [person.key, person]));

  // After a new list nobody may have what was chosen: it is not offered then, so it must not hide everybody.
  const kinds = (Object.keys(LEAD_KINDS) as LeadKind[]).filter((key) => people.some((person) => person.rows.some((row) => row.kind === key)));
  const kind = wantedKinds.filter((key) => kinds.includes(key));
  const ofKind = (person: Person) => (kind.length > 0 ? person.rows.filter((row) => kind.includes(row.kind)) : person.rows);
  const inKind = people.filter((person) => ofKind(person).length > 0);
  const statuses = new Map<string, number>();
  for (const person of inKind) for (const name of new Set(ofKind(person).map((row) => row.status))) statuses.set(name, (statuses.get(name) ?? 0) + 1);
  const status = wantedStatuses.filter((name) => statuses.has(name));
  const wanted = useDeferredValue(query).replace(/\s/g, "").toLowerCase();
  const fitting = inKind
    .filter((person) => !onlyToday || todays === 0 || isToday(person))
    .filter((person) => status.length === 0 || ofKind(person).some((row) => status.includes(row.status)))
    .filter((person) => !wanted || [person.name, numberOf(person), person.match.state === "linked" ? person.match.kakaoName : ""].some((text) => text.replace(/\s/g, "").toLowerCase().includes(wanted)))
    .sort((a, b) => Number(isToday(b)) - Number(isToday(a))); // stable: otherwise the latest first, as the office sends them
  const count = { linked: 0, check: 0, none: 0 };
  for (const person of fitting) count[showOf(person)]++;
  const shown = fitting.filter((person) => showOf(person) === show);
  const narrowed = fitting.length < people.length;
  const tab = TABS[show];
  const linkedNames = useMemo(() => new Set(people.flatMap(({ match }) => (match.state === "linked" ? [match.kakaoName] : []))), [people]);

  const isPicked = (person: Person) => person.rows.some((row) => selected.has(row.id));
  const picked = people.filter(isPicked);
  const reachable = picked.filter((person) => person.friendId !== null);
  const onPage = new Set(shown.map((person) => person.key));
  const outside = picked.filter((person) => !onPage.has(person.key));
  const allTicked = shown.length > 0 && shown.every(isPicked);
  const tick = (who: Person[], on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      for (const { id } of who.flatMap((person) => person.rows)) if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  /** The application a memo goes to: the latest one, of the courses filtered now. */
  const memoRow = (person: Person) => (ofKind(person)[0] ?? person.rows[0]).id;

  const view = (next: () => void) => {
    next();
    setVisible(PAGE_SIZE);
  };
  const write = () => {
    putPick({ groupId: null, title: "오피스 내 담당", friends: reachable.flatMap(({ friendId, match }) => (match.state === "linked" ? [{ id: friendId!, name: match.kakaoName }] : [])) });
    router.push(writePage);
  };
  const chosen = choosing === null ? undefined : people.find((person) => person.key === choosing);
  useLook((name) => {
    setKinds([]);
    setStatuses([]);
    setOnlyToday(false);
    const person = people.find((item) => item.name === name && item.match.state !== "linked");
    view(() => setQuery(name));
    if (person) setShow(showOf(person));
  });
  const notAgreed = reachable.filter((person) => !person.agreed);
  const tied = shown.filter((person) => person.auto).length;
  const look = (person: Person) => run(() => findNewFriends(person.key), started);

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
      {writingMemo && (
        <MemoSheet
          names={picked.map((person) => person.name)}
          today={today}
          pending={pending}
          error={notice?.tone === "error" ? notice.text : null}
          onClose={() => {
            setWritingMemo(false);
            setNotice(null);
          }}
          onSave={(content, date) => run(() => saveMemo(picked.map(memoRow), content, date), () => setWritingMemo(false))}
        />
      )}
      {chosen && (
        <FriendSheet
          key={chosen.key}
          person={chosen}
          friendNames={friendNames}
          taken={new Set([...linkedNames].filter((name) => chosen.match.state !== "linked" || name !== chosen.match.kakaoName))}
          onClose={() => setChoosing(null)}
          onFind={
            chosen.last4 && !finding.on && !pending
              ? () => {
                  setChoosing(null);
                  look(chosen);
                }
              : null
          }
          onChoose={(kakaoName) => {
            setChoosing(null);
            tick([chosen], false);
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
              카톡 친구 불러오기
            </Link>
          </section>
        ) : (
          <FindPanel
            finding={finding}
            result={result}
            people={people}
            pending={pending}
            onStop={() => run(stopFinding)}
            onClose={() => run(closeFindNote, close)}
            onChoose={setChoosing}
            onLook={look}
            onPick={(ids) => {
              tick(people.filter((person) => person.friendId !== null && ids.includes(person.friendId)), true);
              view(() => setShow("linked"));
            }}
          />
        )}

        <section className="card p-5" aria-label="내 담당">
          <div className="flex flex-wrap items-center gap-2">
            <p className="mr-auto text-sm text-muted">{received}에 오피스에서 받은 {people.length}명</p>
            <button type="button" className="btn" disabled={pending} onClick={() => run(reloadLeads)}>
              {pending ? "처리 중…" : "새로고침"}
            </button>
          </div>

          <div className="mt-3 flex flex-wrap gap-x-4 border-b border-border sm:gap-x-6" role="group" aria-label="카톡 연결 상태">
            {(Object.keys(TABS) as Show[]).map((key) => (
              <button key={key} type="button" className="-mb-px flex min-h-12 items-center gap-1.5 border-b-2 whitespace-nowrap border-transparent text-base font-medium text-muted hover:text-foreground aria-pressed:border-foreground aria-pressed:font-bold aria-pressed:text-foreground" aria-pressed={show === key} onClick={() => view(() => setShow(key))}>
                {TABS[key].label} <span className={key === "check" && count.check > 0 ? "text-accent" : ""}>{count[key]}</span>
              </button>
            ))}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <input className="input w-60" type="search" aria-label="내 담당에서 찾기" placeholder="이름, 번호, 카톡 이름" value={query} onChange={(event) => view(() => setQuery(event.target.value))} />
            <FilterMenu label="과정" options={kinds.map((key) => ({ value: key, label: LEAD_KINDS[key] }))} value={kind} onChange={(next) => view(() => setKinds(next))} />
            <FilterMenu label="상담 상태" options={[...statuses].sort((a, b) => b[1] - a[1]).map(([name, number]) => ({ value: name, label: `${name} (${number}명)` }))} value={status} onChange={(next) => view(() => setStatuses(next))} />
            {todays > 0 && (
              <label className="flex min-h-11 cursor-pointer items-center gap-2 px-2 text-[15px]">
                <input type="checkbox" className="check" checked={onlyToday} onChange={(event) => view(() => setOnlyToday(event.target.checked))} />
                오늘 연락할 {todays}명만
              </label>
            )}
          </div>

          {show === "linked" && tied > 0 && <p className="mt-3 text-sm text-muted">이름과 번호가 같은 {tied}명은 자동으로 연결했어요. 다른 사람이면 ‘바꾸기’를 눌러 주세요.</p>}
          {show === "check" && checks.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-3 rounded-2xl bg-accent-soft px-4 py-3">
              <p className="mr-auto min-w-0 flex-1 basis-72 text-[15px]">비슷한 카톡 친구가 있어요. 같은 사람이 맞는지 골라 주세요.</p>
              <button type="button" className="btn btn-primary" disabled={pending} onClick={() => (setNotice(null), setChecking(true))}>
                {checks.length}명 한꺼번에 확인
              </button>
            </div>
          )}
          {show === "none" && count.none > 0 && friendNames.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-3 rounded-2xl bg-accent-soft px-4 py-3">
              <p className="mr-auto min-w-0 flex-1 basis-72 text-[15px]">카카오톡에 친구로 추가했으면 눌러 주세요. 최근 담당 20명을 한 번에 찾아 연결해요.</p>
              <button type="button" className="btn btn-primary" disabled={pending || finding.on} onClick={() => run(() => findNewFriends(), started)}>
                카톡에서 한꺼번에 찾기
              </button>
            </div>
          )}

          <PickedOutside people={outside.map((person) => ({ id: people.indexOf(person), name: person.name }))} onRemove={(at) => tick(at.map((index) => people[index]), false)} />

          {shown.length > 0 && (
            <div className={`mt-3 grid min-h-11 items-center gap-x-4 border-b border-border px-2 text-sm text-muted ${tab.grid}`}>
              <label className="flex min-h-11 cursor-pointer items-center gap-3">
                <input type="checkbox" className="check" checked={allTicked} onChange={() => tick(shown, !allTicked)} />
                <span className="whitespace-nowrap">{shown.length}명 모두 선택</span>
              </label>
              <span className="hidden lg:block">과정과 상담 상태</span>
              <span className="hidden lg:block">연락 예정</span>
              <span className="hidden lg:block">{tab.columns}</span>
            </div>
          )}
          <ul>
            {shown.slice(0, visible).map((person) => {
              const { match } = person;
              const next = person.rows.flatMap((row) => row.next ?? []).sort();
              const plan = next.find((day) => day >= today) ?? next.at(-1);
              const name = (
                <span className="min-w-0">
                  <b className="text-base">{person.name}</b> <span className="text-sm whitespace-nowrap text-muted">{numberOf(person)}</span>
                  {person.busy && <span className="block text-sm text-warn">{person.busy}</span>}
                </span>
              );
              return (
                <li key={person.key} className={`grid items-center gap-x-4 gap-y-1 border-b border-border px-2 py-3 text-[15px] ${tab.grid}`}>
                  <label className="flex min-w-0 cursor-pointer items-center gap-3">
                    <input type="checkbox" className="check" checked={isPicked(person)} onChange={(event) => tick([person], event.target.checked)} />
                    {name}
                  </label>
                  <span className="min-w-0 break-keep text-body">
                    {person.rows.map((row) => (
                      <span key={row.id} className="block">
                        {LEAD_KINDS[row.kind]} <span className="text-muted">{row.status}</span>
                      </span>
                    ))}
                  </span>
                  <span className={`text-sm ${plan === today ? "font-bold text-accent" : "text-muted"}`}>{!plan ? "" : plan === today ? "오늘" : plan < today ? `${dayLabel(plan)} 지남` : dayLabel(plan)}</span>
                  {show !== "none" && (
                    <span className="min-w-0 break-words text-body">
                      <span className="text-sm text-muted lg:hidden">{tab.columns}: </span>
                      {match.state === "linked" ? match.kakaoName : match.state === "maybe" && (match.lost ? "연결이 끊겼어요. 다시 골라 주세요" : `${match.candidates[0]?.kakaoName ?? ""}${match.candidates.length > 1 ? ` 외 ${match.candidates.length - 1}명` : ""}`)}
                    </span>
                  )}
                  {show === "linked" ? (
                    <button type="button" className="min-h-9 w-fit text-sm text-muted underline-offset-2 hover:underline disabled:opacity-40 lg:ml-auto" aria-label={`${person.name} 카톡 친구 바꾸기`} disabled={pending || friendNames.length === 0} onClick={() => setChoosing(person.key)}>
                      바꾸기
                    </button>
                  ) : show === "check" ? (
                    <button type="button" className="btn min-h-9 w-fit px-3 text-sm lg:ml-auto" aria-label={`${person.name} 카톡 친구 연결하기`} disabled={pending || friendNames.length === 0} onClick={() => setChoosing(person.key)}>
                      연결하기
                    </button>
                  ) : (
                    <span className="flex items-center gap-4 lg:justify-end">
                      <button type="button" className="min-h-9 text-sm text-muted underline-offset-2 hover:underline disabled:opacity-40" aria-label={`${person.name} 카톡 친구 직접 고르기`} disabled={pending || friendNames.length === 0} onClick={() => setChoosing(person.key)}>
                        직접 고르기
                      </button>
                      {person.last4 && friendNames.length > 0 && (
                        <button type="button" className="btn min-h-9 px-3 text-sm" aria-label={`${person.name} 카톡에서 찾기`} disabled={pending || finding.on} onClick={() => look(person)}>
                          카톡에서 찾기
                        </button>
                      )}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {shown.length === 0 && (
            <p className="py-10 text-center text-[15px] text-muted">
              {people.length === 0 ? "오피스 워크스페이스에 내 담당이 없어요." : !narrowed ? tab.empty : fitting.length === 0 ? "여기에 맞는 사람이 없어요." : `이 탭에는 없어요. ${(Object.keys(TABS) as Show[]).filter((key) => count[key] > 0).map((key) => `‘${TABS[key].label}’에 ${count[key]}명`).join(", ")} 있어요.`}
            </p>
          )}
          {shown.length > visible && (
            <button type="button" className="btn mt-4 w-full" onClick={() => setVisible((current) => current + PAGE_SIZE)}>
              더 보기 ({shown.length - visible}명 남음)
            </button>
          )}
        </section>

        {picked.length > 0 && (
          <div className="sticky bottom-4 z-10">
            {notAgreed.length > 0 && (
              <p className="mx-auto mb-2 flex w-fit flex-wrap items-center gap-x-3 rounded-2xl bg-warn-soft px-4 py-2 text-sm text-warn shadow-lg">
                이 중 {notAgreed.length}명은 광고 수신 동의 기록이 없어요. 광고라면 빼고 보내 주세요.
                <button type="button" className="font-bold underline underline-offset-2" onClick={() => tick(notAgreed, false)}>
                  {notAgreed.length}명 빼기
                </button>
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn btn-big flex-1 basis-60 bg-surface shadow-lg" disabled={pending} onClick={() => (setNotice(null), setWritingMemo(true))}>
                {picked.length}명 메모·연락 예정일
              </button>
              <button type="button" className="btn btn-primary btn-big flex-1 basis-60 shadow-lg" disabled={reachable.length === 0} onClick={write}>
                {reachable.length === 0 ? "카톡 연결된 사람이 없어요" : reachable.length < picked.length ? `카톡 연결된 ${reachable.length}명에게 카톡 쓰기` : `고른 ${picked.length}명에게 카톡 쓰기`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
