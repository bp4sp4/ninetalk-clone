"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { NoticeBar } from "@/components/notice-bar";
import { useAction } from "@/components/use-action";
import { addFriends } from "@/lib/actions";
import type { Group, SenderType } from "@/lib/data";
import {
  DAEMON_STATE_LABELS,
  DaemonError,
  KAKAO_BLOCKING_STATES,
  getDaemonStatus,
  getSyncedFriends,
  startFriendSync,
  stopFriendSync,
} from "@/lib/daemon";
import { findPayer, type Payer, type PayerMatch } from "@/lib/payers";

const POLL_MS = 700;
const RECHECK_MS = 4000;

type Phase = "checking" | "offline" | "idle" | "syncing" | "review";

// key: the name as the PC program read it; name: what will be registered (the user can correct OCR misreads).
type Candidate = { key: string; name: string; kakaoCount: number; uncertain: boolean; registered: boolean };

/** Found by the name as corrected, or else as read: a row does not leave the list while its name is being typed. */
const payerOf = (item: Pick<Candidate, "key" | "name">, payers: Payer[]) => findPayer(item.name, payers) ?? findPayer(item.key, payers);

/**
 * Preselected: new, unambiguous and read with confidence, and not somebody who only may be a student. Nobody when the
 * poor recognizer read them: it gets names wrong without noticing.
 */
const preselected = (item: Candidate, payers: Payer[], precise: boolean) =>
  precise && !item.registered && item.kakaoCount === 1 && !item.uncertain && !["number", "misread"].includes(findPayer(item.key, payers)?.how ?? "");

/** The PC program is reading, but because the app looks for new friends by itself (lib/auto/friends.ts): not a result to show here. */
const byItself = () =>
  fetch("/api/auto")
    .then((res) => res.json() as Promise<{ readingFriends?: boolean }>)
    .then((answer) => answer.readingFriends === true, () => false);

type ReadSummary = { total: number | null; read: number; unreadable: number; unchecked: number; keyword: string | null; precise: boolean };

/** paid: this staff member's students who paid on the SD site; null: the office did not send them, undefined: no office. */
export function KakaoImport({ existingNames, groups, paid }: { existingNames: string[]; groups: Group[]; paid?: Payer[] | null }) {
  const payers = useMemo(() => paid ?? [], [paid]);
  const { pending, notice, setNotice, run } = useAction();

  const [phase, setPhase] = useState<Phase>("checking");
  const [daemonState, setDaemonState] = useState<string>("");
  const [keyword, setKeyword] = useState("");
  const [syncKeyword, setSyncKeyword] = useState<string | null>(null);
  const [syncCount, setSyncCount] = useState(0);
  /** Names looked up so far, once the list itself is read. */
  const [checkCount, setCheckCount] = useState<number | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [summary, setSummary] = useState<ReadSummary | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showRegistered, setShowRegistered] = useState(false);
  const [uncertainOnly, setUncertainOnly] = useState(false);
  const [onlyPayers, setOnlyPayers] = useState(true);
  const paidOnly = onlyPayers && payers.length > 0;
  /** What the user ticked or unticked by hand. With "결제한 학생만" on, a friend who did not pay needs this to be registered. */
  const [byHand, setByHand] = useState<Map<string, boolean>>(new Map());
  /** Friends ticked or renamed one by one: found by a search, they stay in the list when it is cleared. */
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [senderType, setSenderType] = useState<SenderType>("Honorific");
  const [groupId, setGroupId] = useState("");

  const existing = useMemo(() => new Set(existingNames), [existingNames]);

  const checkDaemon = useCallback(async () => {
    setPhase("checking");
    try {
      const { status } = await getDaemonStatus();
      setDaemonState(status);
      setPhase(status === "GetKaoFriends" && !(await byItself()) ? "syncing" : "idle");
    } catch {
      setPhase("offline");
    }
  }, []);

  useEffect(() => {
    // Initial probe of the local PC program; state updates land after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    checkDaemon();
  }, [checkDaemon]);

  // KakaoTalk or the PC program is often started only now: show it without a click.
  useEffect(() => {
    if (phase !== "offline" && phase !== "idle") return;
    let gone = false;
    let silent = 0;
    const timer = setInterval(async () => {
      const status = await getDaemonStatus().then((answer) => answer.status, () => null);
      const reading = status === "GetKaoFriends" && !(await byItself());
      // One late answer is not a lost connection.
      if (gone || (status === null && ++silent < 2)) return;
      if (status) silent = 0;
      if (status) setDaemonState(status);
      setPhase(status === null ? "offline" : reading ? "syncing" : "idle");
    }, RECHECK_MS);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [phase]);

  const loadResult = useCallback(async () => {
    try {
      const result = await getSyncedFriends();
      const byName = new Map<string, { kakaoCount: number; uncertain: boolean }>();
      result.friend_list.forEach(({ name, ocr_uncertain }) => {
        const entry = byName.get(name) ?? { kakaoCount: 0, uncertain: false };
        byName.set(name, { kakaoCount: entry.kakaoCount + 1, uncertain: entry.uncertain || ocr_uncertain === true });
      });
      const list = [...byName].map(([name, entry]) => ({ key: name, name, ...entry, registered: existing.has(name) }));
      setCandidates(list);
      setSummary({
        total: result.kakao_friend_count ?? null,
        read: result.friend_list.length,
        unreadable: result.unreadable_count ?? 0,
        unchecked: result.unchecked_count ?? 0,
        keyword: syncKeyword,
        precise: result.ocr_precise !== false,
      });
      setSelected(new Set(list.filter((item) => preselected(item, payers, result.ocr_precise !== false)).map((item) => item.key)));
      setByHand(new Map());
      setTouched(new Set());
      setUncertainOnly(false);
      setFilter("");
      setPhase("review");
    } catch {
      setNotice({ tone: "error", text: "불러온 친구 목록을 받지 못했습니다. PC 프로그램을 확인해 주세요." });
      setPhase("idle");
    }
  }, [existing, payers, syncKeyword, setNotice]);

  // While syncing, follow the PC program's progress until it returns to Ready.
  useEffect(() => {
    if (phase !== "syncing") return;
    let failures = 0;
    const timer = setInterval(async () => {
      try {
        const status = await getDaemonStatus();
        failures = 0;
        setDaemonState(status.status);
        setSyncCount(status.current_sync_cnt ?? 0);
        setCheckCount(status.current_check_cnt ?? null);
        if (status.status === "GetKaoFriends") return;
        clearInterval(timer);
        if (KAKAO_BLOCKING_STATES.has(status.status)) {
          setNotice({ tone: "error", text: `카카오톡 상태를 확인해 주세요: ${DAEMON_STATE_LABELS[status.status] ?? status.status}` });
          setPhase("idle");
          return;
        }
        // A failed read still ends in Ready; show why, along with whatever was read before it stopped.
        if (status.last_error) {
          setNotice({ tone: "error", text: `친구 목록을 끝까지 읽지 못했습니다: ${status.last_error} (읽은 데까지만 보여 드립니다)` });
        }
        loadResult();
      } catch {
        if (++failures >= 3) {
          clearInterval(timer);
          setNotice({ tone: "error", text: "PC 프로그램과 연결이 끊어졌습니다." });
          setPhase("offline");
        }
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [phase, loadResult, setNotice]);

  const start = async (mode: "Start-all" | "Start-search") => {
    if (mode === "Start-search" && !keyword.trim()) {
      setNotice({ tone: "error", text: "검색할 이름을 입력하세요." });
      return;
    }
    setNotice(null);
    try {
      const status = await getDaemonStatus();
      if (KAKAO_BLOCKING_STATES.has(status.status)) {
        setDaemonState(status.status);
        setNotice({ tone: "error", text: `카카오톡이 준비되지 않았습니다: ${DAEMON_STATE_LABELS[status.status] ?? status.status}` });
        return;
      }
      await startFriendSync(mode, mode === "Start-search" ? keyword.trim() : undefined, existingNames);
      setSyncKeyword(mode === "Start-search" ? keyword.trim() : null);
      setSyncCount(0);
      setCheckCount(null);
      setPhase("syncing");
    } catch (error) {
      // Only the PC program's own answers are worded for the user; network errors ("Failed to fetch") are not.
      const reason = error instanceof DaemonError ? ` ${error.message}` : "";
      setNotice({ tone: "error", text: `불러오기를 시작하지 못했습니다.${reason || " PC 프로그램이 다른 작업 중인지 확인해 주세요."}` });
    }
  };

  const stop = async () => {
    try {
      await stopFriendSync();
    } finally {
      loadResult();
    }
  };

  // Duplicates are counted on the names that will be registered, so a correction that collides with another friend shows up.
  const nameCounts = useMemo(() => {
    const counts = new Map<string, number>();
    candidates.forEach((item) => {
      const name = item.name.trim();
      if (name) counts.set(name, (counts.get(name) ?? 0) + item.kakaoCount);
    });
    return counts;
  }, [candidates]);
  const sameNameCount = (item: Candidate) => nameCounts.get(item.name.trim()) ?? 0;

  const payerMatches = useMemo(() => new Map(candidates.map((item) => [item.key, payerOf(item, payers)])), [candidates, payers]);
  // With "결제한 학생만" on, everybody else is out, not counted and not registered, unless ticked or corrected by hand.
  // A search shows them, and those the user has touched stay in the list.
  const unpaid = (item: Candidate) => paidOnly && !payerMatches.get(item.key);
  const isChecked = (item: Candidate) => selected.has(item.key) && (!unpaid(item) || (byHand.get(item.key) ?? item.name !== item.key));
  const scoped = candidates.filter((item) => !unpaid(item) || isChecked(item));
  // By name and number: one person can have two accounts on the SD site.
  const personOf = (payer: Payer) => `${payer.name} ${payer.last4}`;
  const foundPayers = new Set([...payerMatches.values()].flatMap((match) => (match?.how === "sure" || match?.how === "name" ? [personOf(match.payer)] : [])));
  const doubtfulCount = [...payerMatches.values()].filter((match) => match?.how === "number" || match?.how === "misread").length;
  // A search or a read that was stopped does not tell who is missing.
  const readAll = summary !== null && !summary.keyword && summary.total !== null;
  const lostPayers = payers.filter((payer) => !foundPayers.has(personOf(payer)));

  // Search within what was read: the name as read and as corrected, ignoring spaces and case
  // (KakaoTalk names can also arrive as decomposed Hangul, so both sides are composed first).
  const query = searchKey(filter);
  const matchesFilter = (item: Candidate) => !query || searchKey(item.name).includes(query) || searchKey(item.key).includes(query);
  const uncertainCount = scoped.filter((item) => item.uncertain && !item.registered).length;
  const searching = query !== "" || Boolean(summary?.keyword);
  const visible = candidates.filter(
    (item) =>
      (searching || !unpaid(item) || touched.has(item.key)) &&
      (showRegistered || !item.registered) && (!uncertainOnly || uncertainCount === 0 || item.uncertain) && matchesFilter(item),
  );
  const uncheckedUnpaid = visible.filter((item) => unpaid(item) && !item.registered && !isChecked(item)).length;
  const selectedHidden = scoped.filter((item) => isChecked(item) && !visible.includes(item)).length;
  const pickedCount = scoped.filter(unpaid).length;
  const newCount = scoped.filter((item) => !item.registered).length;
  const duplicateCount = scoped.filter((item) => sameNameCount(item) > 1).length;
  const selectedNames = [...new Set(scoped.filter(isChecked).map((item) => item.name.trim()).filter(Boolean))];
  const tickable = visible.filter((item) => item.name.trim());
  const allVisibleSelected = tickable.length > 0 && tickable.every(isChecked);

  let nothing = "새로 등록할 친구가 없습니다.";
  if (summary?.keyword) nothing = candidates.length === 0 ? `${summary.total === null ? "여기까지 읽은 친구 중에는 " : ""}이 글자가 이름에 들어간 친구가 없습니다.` : "찾은 친구는 이미 등록되어 있습니다.";
  else if (paidOnly && scoped.length === 0) nothing = "카톡 친구 중에 SD에서 결제한 학생을 찾지 못했습니다.";

  const select = (keys: string[], on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      keys.forEach((key) => (on ? next.add(key) : next.delete(key)));
      return next;
    });

  const touch = (keys: string[]) => setTouched((current) => new Set([...current, ...keys]));
  const setHand = (keys: string[], on: boolean) => setByHand((current) => new Map([...current, ...keys.map((key) => [key, on] as const)]));

  const tickOne = (key: string, on: boolean) => {
    select([key], on);
    setHand([key], on);
    touch([key]);
  };

  // Among all friends ("결제한 학생만" off) this picks nobody in particular, so it must not bring them into the paid
  // students' list: it only takes back what was picked one by one.
  const tickAll = (items: Candidate[], on: boolean) => {
    const keys = items.map((item) => item.key);
    select(keys, on);
    if (!on) setHand(items.filter((item) => byHand.has(item.key) || item.name !== item.key).map((item) => item.key), false);
    else if (paidOnly) {
      setHand(keys, true);
      touch(keys);
    }
  };

  const rename = (key: string, name: string) => {
    setCandidates((list) => list.map((item) => (item.key === key ? { ...item, name } : item)));
    touch([key]);
    const item = candidates.find((one) => one.key === key);
    if (!item) return;
    if (!name.trim()) select([key], false);
    else if (name === key) select([key], byHand.get(key) ?? preselected(item, payers, summary?.precise !== false)); // put back: as it was before
    else {
      // Fixing a name counts as reviewing it, so pick it up, also when it was unticked before.
      select([key], !existing.has(name.trim()));
      if (byHand.get(key) === false)
        setByHand((current) => {
          const next = new Map(current);
          next.delete(key);
          return next;
        });
    }
  };

  const importSelected = () =>
    run(
      () => addFriends(selectedNames, senderType, groupId ? Number(groupId) : undefined),
      () => {
        const done = new Set(scoped.filter(isChecked).map((item) => item.key));
        setCandidates((list) => list.map((item) => (done.has(item.key) ? { ...item, registered: true } : item)));
        setSelected(new Set());
        // Only those just registered: a friend unticked by hand before this must stay out.
        setHand([...done], false);
      },
    );

  return (
    <div className="space-y-5">
      <NoticeBar notice={notice} onClose={() => setNotice(null)} />

      {phase === "checking" && <div className="card p-6 text-sm text-muted">PC 프로그램 연결을 확인하는 중…</div>}

      {phase === "offline" && (
        <div className="card space-y-3 p-6">
          <p className="font-medium">PC 프로그램에 연결할 수 없습니다.</p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
            <li>이 컴퓨터에서 PC 프로그램이 실행 중인지 확인하세요.</li>
            <li>PC 카카오톡이 켜져 있고 로그인되어 있어야 합니다.</li>
            <li>개발 중이라면 web 폴더에서 <code className="rounded bg-black/5 px-1">npm run mock-daemon</code> 으로 테스트용 프로그램을 띄울 수 있습니다.</li>
          </ul>
          <button type="button" className="btn" onClick={checkDaemon}>
            다시 확인
          </button>
        </div>
      )}

      {phase === "idle" && (
        <div className="grid gap-4 md:grid-cols-2">
          <section className="card flex flex-col p-5">
            <h2 className="font-bold">친구 전체 불러오기</h2>
            <p className="mt-1 flex-1 text-sm text-muted">
              친구 탭을 끝까지 읽은 뒤, 이름이 맞는지 한 명씩 카카오톡 검색으로 확인합니다. 친구가 1,000명이면 20분 넘게 걸릴 수 있고, 그동안 PC 카카오톡을 건드리지 마세요. 카카오톡 창을 세로로 길게
              늘려 두면 더 빨리 끝납니다.
            </p>
            <button type="button" className="btn btn-kakao mt-4" onClick={() => start("Start-all")}>
              전체 불러오기
            </button>
          </section>
          <section className="card flex flex-col p-5">
            <h2 className="font-bold">이름으로 찾아 불러오기</h2>
            <p className="mt-1 text-sm text-muted">
              이 글자가 이름에 들어간 친구만 가져옵니다. 그래도 친구 목록은 끝까지 읽으니, 한두 명이면{" "}
              <Link href="/friends" className="text-accent underline">
                친구 관리
              </Link>
              에서 이름을 직접 추가하는 것이 빠릅니다.
            </p>
            <form
              className="mt-4 flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                start("Start-search");
              }}
            >
              <input className="input" placeholder="예: 김, 사장님" value={keyword} maxLength={20} onChange={(event) => setKeyword(event.target.value)} />
              <button type="submit" className="btn btn-primary shrink-0">
                찾기
              </button>
            </form>
          </section>
          {daemonState && daemonState !== "Ready" && (
            <p className="text-sm text-muted md:col-span-2">현재 PC 프로그램 상태: {DAEMON_STATE_LABELS[daemonState] ?? daemonState}</p>
          )}
        </div>
      )}

      {phase === "syncing" && (
        <div className="card flex flex-wrap items-center gap-4 p-6">
          <span className="h-5 w-5 animate-spin rounded-full border-2 border-foreground/20 border-t-foreground" aria-hidden />
          <div className="flex-1">
            <p className="font-medium">
              {checkCount === null
                ? `카카오톡에서 친구를 읽는 중… ${syncCount.toLocaleString("ko-KR")}명`
                : `이름이 맞는지 카카오톡 검색으로 확인하는 중… ${syncCount.toLocaleString("ko-KR")}명 중 ${checkCount.toLocaleString("ko-KR")}명`}
            </p>
            <p className="text-sm text-muted">끝날 때까지 PC 카카오톡 창을 건드리지 마세요.</p>
          </div>
          <button type="button" className="btn" onClick={stop}>
            {checkCount === null ? "여기까지만" : "확인 그만하고 보기"}
          </button>
        </div>
      )}

      {phase === "review" && (
        <section className="card">
          {summary && <ReadSummaryBar summary={summary} />}

          {paid !== undefined && payers.length === 0 && (
            <p className="border-b border-border bg-warn-soft px-4 py-2 text-xs text-warn">
              {paid === null ? "SD에서 결제한 학생 명단을 아직 받지 못해" : "SD에서 결제한 담당 학생이 아직 없어"} 카톡 친구를 모두 보여 드립니다.
            </p>
          )}
          {payers.length > 0 && (
            <div className="border-b border-border px-4 py-3 text-sm">
              <label className="flex w-fit cursor-pointer items-center gap-2 font-medium">
                <input type="checkbox" checked={paidOnly} onChange={(event) => setOnlyPayers(event.target.checked)} />
                SD에서 결제한 학생만 보기
              </label>
              {readAll && (
                <p className="mt-1 text-xs text-muted">
                  결제한 담당 학생 {payers.length}명 중 {payers.length - lostPayers.length}명을 카톡 친구에서 찾았습니다.
                  {doubtfulCount > 0 && ` 이름이나 번호가 조금 다른 ${doubtfulCount}명은 확인해 주세요.`}
                </p>
              )}
              {readAll && lostPayers.length > 0 && (
                <details className="mt-1 text-xs text-muted">
                  <summary className="cursor-pointer">찾지 못한 학생 {lostPayers.length}명 보기</summary>
                  <p className="mt-1 max-h-24 overflow-y-auto">{lostPayers.map((payer) => `${payer.name}${payer.last4 && ` ${payer.last4}`}`).join(", ")}</p>
                  <p className="mt-1">카톡 친구 이름에 학생 이름이 그대로 들어 있어야 찾을 수 있습니다.</p>
                </details>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 border-b border-border p-4 text-sm">
            <p>
              {paidOnly ? "결제한 학생" : "불러온 이름"} <strong>{scoped.length - pickedCount}{paidOnly ? "명" : "개"}</strong>
              {pickedCount > 0 && <> · 직접 고른 친구 <strong>{pickedCount}명</strong></>} · 새로운 친구 <strong>{newCount}명</strong>
              {uncertainCount > 0 && <span className="text-warn"> · 확인 필요 {uncertainCount}명</span>}
              {duplicateCount > 0 && <span className="text-warn"> · 동명이인 {duplicateCount}명</span>}
            </p>
            <div className="ml-auto flex flex-wrap items-center gap-3">
              {uncertainCount > 0 && (
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={uncertainOnly} onChange={(event) => setUncertainOnly(event.target.checked)} />
                  확인 필요만 보기
                </label>
              )}
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={showRegistered} onChange={(event) => setShowRegistered(event.target.checked)} />
                이미 등록한 친구도 보기
              </label>
              <button type="button" className="btn" onClick={() => setPhase("idle")}>
                다시 불러오기
              </button>
            </div>
          </div>

          {uncertainCount > 0 && (
            <p className="border-b border-border bg-warn-soft px-4 py-2 text-xs text-warn">
              <strong>확인 필요</strong> 표시는 카카오톡 검색으로도 맞는지 확인하지 못한 이름이라 기본으로 선택하지 않았습니다. PC 카카오톡 친구 목록과 비교해 이름을 고친 뒤
              선택하세요(이름을 고치면 자동으로 선택됩니다). 한 글자라도 다르면 보낼 때 친구를 찾지 못하거나 다른 사람에게 갈 수 있습니다.
            </p>
          )}
          {duplicateCount > 0 && (
            <p className="border-b border-border bg-warn-soft px-4 py-2 text-xs text-warn">
              동명이인은 이름으로 채팅방을 찾을 때 다른 사람에게 갈 수 있어 기본으로 선택하지 않았습니다. 카카오톡에서 이름을 다르게 바꾼 뒤 다시 불러오는 것을 권장합니다.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3 text-sm">
            <input
              type="search"
              className="input max-w-xs"
              placeholder={paidOnly ? "이름 검색 (결제 안 한 친구도)" : "불러온 목록에서 이름 검색"}
              aria-label="불러온 목록에서 이름 검색"
              value={filter}
              maxLength={50}
              onChange={(event) => setFilter(event.target.value)}
            />
            <span className="text-muted">
              {[searching && `검색 결과 ${visible.length}명`, uncheckedUnpaid > 0 && searching && `결제 명단에 없는 친구 ${uncheckedUnpaid}명은 직접 선택해야 등록됩니다`, selectedHidden > 0 && `지금 안 보이는 선택 ${selectedHidden}명도 함께 등록됩니다`].filter(Boolean).join(" · ")}
            </span>
          </div>

          {visible.length === 0 ? (
            <p className="p-10 text-center text-sm text-muted">
              {query ? (
                <>
                  &lsquo;{filter.trim()}&rsquo;(이)가 들어간 이름이 없습니다.
                  {uncertainOnly && uncertainCount > 0 && " '확인 필요만 보기'가 켜져 있어 다른 친구는 안 보입니다."}
                  {!showRegistered && " 이미 등록한 친구는 '이미 등록한 친구도 보기'를 켜면 보입니다."}
                </>
              ) : (
                <>
                  {nothing}{" "}
                  {paidOnly && !searching && "결제하지 않은 친구는 위에서 이름으로 검색해 주세요. "}
                  <Link href="/friends" className="text-accent underline">
                    친구 관리로 가기
                  </Link>
                </>
              )}
            </p>
          ) : (
            <ul className="max-h-[32rem] divide-y divide-border/60 overflow-y-auto">
              <li className="sticky top-0 z-10 flex items-center gap-3 bg-surface px-4 py-2 text-xs text-muted">
                <input
                  type="checkbox"
                  aria-label="전체 선택"
                  checked={allVisibleSelected}
                  onChange={() => tickAll(tickable, !allVisibleSelected)}
                />
                이름 <span className="text-muted/80">(눌러서 고칠 수 있습니다)</span>
              </li>
              {visible.map((item) => (
                <CandidateRow
                  key={item.key}
                  item={item}
                  payer={payerMatches.get(item.key) ?? null}
                  unpaid={unpaid(item)}
                  checked={isChecked(item)}
                  sameNameCount={sameNameCount(item)}
                  alreadyRegistered={item.registered || existing.has(item.name.trim())}
                  onCheck={(on) => tickOne(item.key, on)}
                  onRename={(name) => rename(item.key, name)}
                />
              ))}
            </ul>
          )}

          <div className="flex flex-wrap items-center gap-2 border-t border-border p-4">
            <select className="input w-auto" value={senderType} onChange={(event) => setSenderType(event.target.value as SenderType)}>
              <option value="Honorific">존댓말로 보내기</option>
              <option value="TalkDown">반말로 보내기</option>
            </select>
            <select className="input w-auto" value={groupId} onChange={(event) => setGroupId(event.target.value)}>
              <option value="">그룹 없이</option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.label} 그룹에 넣기
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-primary ml-auto" disabled={pending || selectedNames.length === 0} onClick={importSelected}>
              {selectedNames.length}명 등록하기
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

/** For the name search: composed Hangul, no spaces, lower case. */
function searchKey(text: string) {
  return text.normalize("NFC").replace(/\s+/g, "").toLowerCase();
}

function PayerTag({ match: { payer, how } }: { match: PayerMatch }) {
  if (how === "sure") return <span className="rounded bg-ok-soft px-1.5 py-0.5 text-[11px] text-ok">결제한 학생</span>;
  const why = {
    name: "결제한 학생과 이름이 같음",
    number: `이름은 같은데 번호가 다름 (SD ${payer.last4})`,
    misread: `SD 이름은 ${payer.name}`,
  }[how];
  return <span className="rounded bg-warn-soft px-1.5 py-0.5 text-[11px] text-warn">{why}</span>;
}

function ReadSummaryBar({ summary }: { summary: ReadSummary }) {
  const { total, read, unreadable, unchecked, keyword, precise } = summary;
  // Fewer rows than KakaoTalk's own count (and not explained by unreadable rows): some friends were skipped.
  const missing = !keyword && total !== null ? total - read - unreadable : 0;
  const head = keyword
    ? `'${keyword}'(이)가 들어간 이름 ${read}명을 찾았습니다`
    : total !== null
      ? `PC 카카오톡 친구 ${total}명 중 ${read}명을 읽었습니다`
      : `PC 카카오톡에서 친구 ${read}명을 읽었습니다`;
  return (
    <div className="border-b border-border bg-fill px-4 py-3 text-sm">
      <p className="font-medium">
        {head}
        {unreadable > 0 && <span className="text-danger">, {unreadable}명은 이름을 읽지 못했습니다</span>}.
      </p>
      {!precise && (
        <p className="mt-0.5 text-xs text-danger">
          이 PC에서 정밀 글자 인식이 켜지지 않아 틀린 이름이 많을 수 있습니다. 등록하지 말고 한평생톡을 껐다가 다시 켠 뒤 불러와 보세요. 그래도 이 말이
          보이면 관리자에게 알려 주세요.
        </p>
      )}
      {missing > 0 && (
        <p className="mt-0.5 text-xs text-danger">
          카카오톡에 표시된 수보다 {missing}명 적게 읽었습니다. 읽는 도중 카카오톡 창이 움직였거나 가려졌을 수 있으니, 카카오톡을 건드리지 말고 다시
          불러와 보세요.
        </p>
      )}
      {unchecked > 0 && (
        <p className="mt-1 text-danger">
          그중 {unchecked.toLocaleString("ko-KR")}명은 카카오톡 검색으로 이름을 확인하지 못했습니다. 잘못 읽은 이름이 있을 수 있으니, 등록할 친구의 이름을 한 번 봐 주세요.
        </p>
      )}
      {unreadable > 0 && (
        <p className="mt-0.5 text-xs text-muted">
          {keyword ? "이름을 읽지 못한 친구는 검색 결과에서 빠졌을 수 있습니다. " : "읽지 못한 친구는 목록에 없습니다. "}
          필요하면{" "}
          <Link href="/friends" className="text-accent underline">
            친구 관리
          </Link>
          에서 이름을 직접 추가하세요.
        </p>
      )}
    </div>
  );
}

function CandidateRow({
  item,
  payer,
  unpaid,
  checked,
  sameNameCount,
  alreadyRegistered,
  onCheck,
  onRename,
}: {
  item: Candidate;
  payer: PayerMatch | null;
  unpaid: boolean;
  checked: boolean;
  sameNameCount: number;
  alreadyRegistered: boolean;
  onCheck: (on: boolean) => void;
  onRename: (name: string) => void;
}) {
  const edited = item.name !== item.key;
  const needsCheck = item.uncertain && !edited;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1.5 text-sm hover:bg-fill">
      <input type="checkbox" aria-label={`${item.name || item.key} 선택`} checked={checked} disabled={!item.name.trim()} onChange={(event) => onCheck(event.target.checked)} />
      <input
        className={`w-72 max-w-full rounded-md border px-2 py-1 outline-none transition focus:border-foreground/40 focus:bg-surface focus:ring-2 focus:ring-foreground/10 ${
          needsCheck ? "border-transparent bg-warn-soft" : "border-transparent bg-transparent hover:border-border"
        }`}
        aria-label={`${item.key} 이름 고치기`}
        value={item.name}
        maxLength={50}
        spellCheck={false}
        onChange={(event) => onRename(event.target.value)}
      />
      {needsCheck && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-800">확인 필요</span>}
      {edited && (
        <span className="flex items-center gap-1 text-[11px] text-muted">
          <span className="rounded bg-sky-100 px-1.5 py-0.5 text-sky-800">수정됨</span>
          읽은 이름: {item.key}
          <button type="button" className="underline hover:text-foreground" onClick={() => onRename(item.key)}>
            되돌리기
          </button>
        </span>
      )}
      {payer && <PayerTag match={payer} />}
      {unpaid && <span className="rounded bg-fill px-1.5 py-0.5 text-[11px] text-muted">결제 명단에 없음</span>}
      {sameNameCount > 1 && (
        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-800">동명이인 {sameNameCount}</span>
      )}
      {alreadyRegistered && <span className="rounded bg-fill px-1.5 py-0.5 text-[11px] text-muted">등록됨</span>}
    </li>
  );
}
