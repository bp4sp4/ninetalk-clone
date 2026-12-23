"use client";

import { useRef, useState, type ReactNode } from "react";
import type { Looked } from "@/lib/look";
import { searchKey } from "@/lib/message";

const SHOWN = 30;

const ask = (body: { query: string } | { stop: true }) => fetch("/api/look", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Adds one person: found in KakaoTalk by a part of the name, or typed as it is. */
export function FindFriend({ names, pending, options, onAdd }: { /** Registered names, the latest first. */ names: string[]; pending: boolean; options: ReactNode; onAdd: (name: string, onDone: () => void) => void }) {
  const [query, setQuery] = useState("");
  const [looking, setLooking] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<({ query: string } & Looked) | null>(null);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const typedInput = useRef<HTMLInputElement>(null);
  const stopped = useRef(false);

  const wanted = query.trim();
  const tooShort = searchKey(wanted).length < 2;
  const registered = new Set(names);

  const look = async () => {
    if (tooShort || looking !== null) return;
    stopped.current = false;
    setOutcome(null);
    setLooking(wanted);
    // It goes on while another page is looked at; this one is kept and has the answer when it is shown again.
    const answer = await ask({ query: wanted })
      .then((res) => (res.ok ? (res.json() as Promise<Looked>) : Promise.reject()))
      .catch((): Looked => ({ hits: [], unreadable: 0, problem: "찾지 못했어요. 잠시 뒤 다시 눌러 주세요." }));
    setLooking(null);
    setOutcome({ query: wanted, ...answer, problem: answer.problem || (stopped.current ? "찾기를 멈췄어요." : "") });
  };

  const stop = () => {
    stopped.current = true;
    ask({ stop: true }).catch(() => {});
  };

  const typeIt = (name: string) => {
    setTyping(true);
    setTyped(name);
    // Only there once it is drawn.
    setTimeout(() => typedInput.current?.focus());
  };

  return (
    <div>
      <h2 className="text-[17px] font-bold">카톡에서 이름으로 찾기</h2>
      <p className="mt-1 text-sm text-body">먼저 카카오톡에 친구로 추가한 다음, 이름이나 번호 일부를 넣어 주세요.</p>
      <form
        className="mt-4 flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          look();
        }}
      >
        <input className="input min-w-52 flex-1" type="search" aria-label="카톡에서 찾을 이름이나 번호" placeholder="예: 홍길동, 홍길동1234" maxLength={50} value={query} onChange={(event) => setQuery(event.target.value)} />
        {looking === null ? (
          <button type="submit" className="btn btn-primary" disabled={tooShort}>
            카톡에서 찾기
          </button>
        ) : (
          <button type="button" className="btn" onClick={stop}>
            그만 찾기
          </button>
        )}
      </form>
      {wanted !== "" && tooShort && <p className="mt-2 text-sm text-muted">두 글자부터 찾을 수 있어요.</p>}
      <div className="mt-3">{options}</div>

      <div role="status">
        {looking !== null && (
          <p className="mt-4 flex items-center gap-3 rounded-2xl bg-fill px-4 py-4 text-[15px]">
            <span className="h-5 w-5 shrink-0 animate-spin rounded-full border-2 border-foreground/20 border-t-foreground motion-reduce:animate-none" aria-hidden />
            카톡에서 ‘{looking}’ 찾는 중이에요. 잠깐 카카오톡을 만지지 말아 주세요.
          </p>
        )}
        {outcome?.problem && <p className="mt-4 rounded-2xl bg-warn-soft px-4 py-3 text-[15px] text-warn">{outcome.problem}</p>}
        {outcome && !outcome.problem && outcome.hits.length === 0 && (
          <p className="mt-4 rounded-2xl bg-fill px-4 py-4 text-[15px] text-body">
            카톡에서 ‘{outcome.query}’ 친구를 찾지 못했어요. 카카오톡에 친구로 추가했는지, 이름을 다르게 저장하지 않았는지 확인해 주세요.
          </p>
        )}
        {outcome && outcome.unreadable > 0 && <p className="mt-3 text-sm text-warn">이름을 읽지 못한 친구가 {outcome.unreadable}명 있어요. 번호까지 넣어 다시 찾거나, 아래에서 직접 적어 주세요.</p>}
      </div>

      {outcome && outcome.hits.length > 0 && (
        <ul className="mt-4 rounded-2xl bg-fill px-4" aria-label="카톡에서 찾은 친구">
          {outcome.hits.slice(0, SHOWN).map((hit) => (
            <li key={hit.name} className="flex min-h-14 items-center gap-3 border-b border-border py-2 last:border-0">
              <span className="min-w-0 flex-1 text-[15px] font-medium break-words">
                {hit.name}
                {hit.count > 1 && <span className="block text-sm font-normal text-warn">카톡에 같은 이름이 {hit.count}명이라 보낼 수 없어요. 카톡에서 이름을 다르게 바꿔 주세요.</span>}
                {hit.uncertain && <span className="block text-sm font-normal text-warn">이름을 잘못 읽었을 수 있어요.</span>}
              </span>
              {hit.count > 1 ? null : registered.has(hit.name) ? (
                <span className="text-sm text-ok">추가돼 있어요</span>
              ) : hit.uncertain ? (
                <button type="button" className="btn bg-surface" disabled={pending} onClick={() => typeIt(hit.name)}>
                  이름 확인하기
                </button>
              ) : (
                <button type="button" className="btn btn-primary" disabled={pending} aria-label={`${hit.name} 추가`} onClick={() => onAdd(hit.name, () => {})}>
                  추가
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {outcome && outcome.hits.length > SHOWN && <p className="mt-2 text-sm text-muted">외 {outcome.hits.length - SHOWN}명이 더 있어요. 번호까지 넣어 다시 찾아 주세요.</p>}

      {typing ? (
        <form
          className="mt-5 border-t border-border pt-4"
          onSubmit={(event) => {
            event.preventDefault();
            onAdd(typed.trim(), () => setTyped(""));
          }}
        >
          <label className="text-sm font-medium" htmlFor="typed-friend">
            카톡에 보이는 이름 그대로 적기
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            <input ref={typedInput} id="typed-friend" className="input min-w-52 flex-1" placeholder="한 글자라도 다르면 카톡을 보낼 수 없어요" maxLength={50} value={typed} onChange={(event) => setTyped(event.target.value)} />
            <button type="submit" className="btn btn-primary" disabled={pending || !typed.trim()}>
              추가
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="mt-4 text-sm text-muted underline underline-offset-2 hover:text-foreground" onClick={() => typeIt(outcome ? "" : wanted)}>
          찾지 않고 이름 직접 적기
        </button>
      )}
    </div>
  );
}
