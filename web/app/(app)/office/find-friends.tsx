"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { FindResult } from "@/lib/leads";
import type { Person } from "./office-view";

export type Finding = { on: boolean; done: number; total: number; note: string; ok: boolean };
const POLL_MS = 700;
const SHOWN = 5;

/** Follows a search for new friends (lib/auto/find.ts), also one that was started before this page was opened. */
export function useFinding(start: Finding) {
  const router = useRouter();
  const [finding, setFinding] = useState(start);
  const { on } = finding;
  useEffect(() => {
    if (!on) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      const answer = await fetch("/api/auto")
        .then((res) => res.json() as Promise<{ finding?: Finding }>)
        .catch(() => null);
      if (gone) return;
      if (answer?.finding) setFinding(answer.finding);
      if (answer?.finding && !answer.finding.on) router.refresh();
      else timer = setTimeout(look, POLL_MS);
    };
    timer = setTimeout(look, POLL_MS);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [on, router]);
  return { finding, started: () => setFinding({ on: true, done: 0, total: 0, note: "", ok: true }), close: () => setFinding((now) => ({ ...now, note: "" })) };
}

/** How a search goes, and then who was found. Nothing while there is neither. */
export function FindPanel({ finding, result, people, pending, onStop, onClose, onChoose, onLook, onPick }: { finding: Finding; result: FindResult | null; people: Person[]; pending: boolean; onStop: () => void; onClose: () => void; /** Says by hand which friend somebody is. */ onChoose: (key: string) => void; /** Looks one person up again, by every way of writing the number. */ onLook: (person: Person) => void; onPick: (friendIds: number[]) => void }) {
  if (finding.on) {
    const { done, total } = finding;
    return (
      <section className="card flex flex-wrap items-center gap-x-4 gap-y-3 p-5" aria-label="새 카톡 친구 찾기">
        <div className="min-w-0 flex-1 basis-72">
          <p className="font-bold" role="status">
            카카오톡에서 찾고 있어요{total > 0 ? ` (${done}/${total})` : "…"}
          </p>
          <p className="mt-0.5 text-sm text-muted">끝날 때까지 카카오톡을 만지지 말아 주세요.</p>
          {total > 0 && (
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-fill">
              <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${(done / total) * 100}%` }} />
            </div>
          )}
        </div>
        <button type="button" className="btn" disabled={pending} onClick={onStop}>
          그만 찾기
        </button>
      </section>
    );
  }
  if (!finding.note) return null;
  const found = (result?.found ?? []).map((one) => {
    const person = people.find((some) => some.rows.some((row) => row.id === one.rowId));
    return { ...one, person, linked: person?.match.state === "linked" && person.match.kakaoName === one.kakaoName };
  });
  const ids = found.flatMap(({ person, linked }) => (linked && person?.friendId != null ? [person.friendId] : []));
  // Of one person alone the note says it already.
  const missed = result && result.found.length + result.doubtful.length + result.there.length + result.missed.length > 1 ? result.missed : [];
  // Those tied since then need nothing more.
  const there = (result?.there ?? []).flatMap(({ rowId }) => people.find((some) => some.match.state !== "linked" && some.rows.some((row) => row.id === rowId)) ?? []);
  return (
    <section className="card p-5" aria-label="새 카톡 친구 찾기 결과">
      <div className="flex items-start gap-3">
        <p className={`flex-1 ${finding.ok ? "font-bold" : "text-warn"}`} role="status">
          {finding.note}
        </p>
        <button type="button" className="shrink-0 text-sm text-muted underline-offset-2 hover:underline" disabled={pending} onClick={onClose}>
          닫기
        </button>
      </div>
      {found.length > 0 && (
        <>
          <ul className="mt-3 max-h-80 overflow-y-auto rounded-2xl bg-fill px-4" aria-label="찾은 친구">
            {found.map(({ kakaoName, name, person, linked }) => (
              <li key={kakaoName} className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-1 border-b border-border py-2 last:border-0">
                <b className="w-24 shrink-0">{name}</b>
                <span className="min-w-0 flex-1 break-words">{kakaoName}</span>
                {linked ? (
                  <span className="text-sm text-ok">연결됨</span>
                ) : (
                  person && (
                    <button type="button" className="text-sm font-medium text-accent" aria-label={`${name} 카톡 친구 연결하기`} onClick={() => onChoose(person.key)}>
                      연결하기
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
          {ids.length > 0 && (
            <button type="button" className="btn btn-primary mt-3" onClick={() => onPick(ids)}>
              찾은 {ids.length}명 고르기
            </button>
          )}
        </>
      )}
      {result && result.doubtful.length > 0 && <p className="mt-3 text-sm text-warn">{result.doubtful.join(", ")}: 같은 이름이 둘이거나 정확히 읽지 못해 추가하지 않았어요. ‘카톡 친구’ 화면에서 직접 추가해 주세요.</p>}
      {result && result.others.length > 0 && (
        <p className="mt-3 text-sm text-warn">
          {result.others.slice(0, SHOWN).join(", ") + (result.others.length > SHOWN ? ` 외 ${result.others.length - SHOWN}명` : "")}: 검색에는 나왔지만 이름이 조금 달라 추가하지 않았어요. 맞는 분이면 ‘카톡 친구’ 화면에서 추가한 뒤 연결해 주세요.
        </p>
      )}
      {result && result.unreadable > 0 && <p className="mt-3 text-sm text-warn">이름을 읽지 못한 친구가 {result.unreadable}명 있어요. ‘카톡 친구’ 화면에서 직접 추가해 주세요.</p>}
      {there.length > 0 && (
        <div className="mt-3 text-sm">
          <p className="text-body">이미 카톡 친구 목록에 있는데 연결되지 않은 {there.length}명이에요. 이름을 눌러 연결해 주세요.</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {there.map((person) => (
              <button key={person.key} type="button" className="chip" aria-label={`${person.name} 카톡 친구 고르기`} disabled={pending} onClick={() => onChoose(person.key)}>
                {person.name}
              </button>
            ))}
          </div>
        </div>
      )}
      {missed.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="w-fit cursor-pointer text-muted">카톡에서 못 찾은 {missed.length}명 보기</summary>
          <p className="mt-2 text-muted">친구로 추가한 사람이 있으면 이름을 눌러 주세요. 그 사람만 더 꼼꼼히 찾아요.</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {missed.map(({ rowId, name }) => {
              const person = people.find((some) => some.rows.some((row) => row.id === rowId));
              return (
                <button key={rowId} type="button" className="chip" aria-label={`${name} 카톡에서 다시 찾기`} disabled={pending || !person || person.match.state === "linked"} onClick={() => onLook(person!)}>
                  {name}
                </button>
              );
            })}
          </div>
        </details>
      )}
    </section>
  );
}
