"use client";

import { useEffect, useRef, useState } from "react";
import { ALIKE, LEAD_KINDS, type Candidate, type QuickKind } from "@/lib/leads";
import type { Person } from "./office-view";

export type Check = { person: Person; kind: QuickKind; candidates: Candidate[] };

const GROUPS: { kind: QuickKind; title: string; note: string }[] = [
  { kind: "sure", title: "이름과 번호가 모두 같아요", note: "미리 골라 두었어요. 아닌 사람만 빼 주세요." },
  { kind: "near", title: "번호는 같은데 이름이 조금 달라요", note: "번호만 우연히 같은 다른 사람일 수 있어요. 한 명씩 보고 골라 주세요." },
  { kind: "name", title: "이름만 같아요", note: "번호를 맞춰 볼 수 없었어요. 동명이인일 수 있으니 쭉 훑어보고 골라 주세요." },
  { kind: "pick", title: "누구인지 골라 주세요", note: "비슷한 친구가 여럿이거나 번호가 달라요. 맞는 카톡 이름을 누르고, 없으면 그냥 두세요." },
];

/** Everybody who may be a KakaoTalk friend in one list, to tie them all with one button. */
export function QuickCheckSheet({ checks, pending, error, onLink, onClose }: { checks: Check[]; pending: boolean; /** Why linking did not work: what is chosen stays. */ error: string | null; onLink: (links: { rowId: string; kakaoName: string }[]) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [picked, setPicked] = useState<ReadonlyMap<string, { kakaoName: string; kind: QuickKind }>>(
    () => new Map(checks.flatMap(({ person, kind, candidates }) => (kind === "sure" ? [[person.key, { kakaoName: candidates[0].kakaoName, kind }] as const] : []))),
  );
  /** Person -> the friend chosen for them. Only what still holds: friends may have changed since, seen when linking failed. */
  const chosen = new Map(
    checks.flatMap(({ person, kind, candidates }) => {
      const pick = picked.get(person.key);
      return pick?.kind === kind && candidates.some(({ kakaoName }) => kakaoName === pick.kakaoName) ? [[person.key, pick.kakaoName] as const] : [];
    }),
  );
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const holder = new Map([...chosen].map(([key, name]) => [name, key]));
  const choose = (some: Check[], kakaoName: (check: Check) => string | null) => {
    const next = new Map([...picked].filter(([key]) => chosen.has(key)));
    const held = new Map(holder);
    for (const check of some) {
      const { key } = check.person;
      const name = kakaoName(check);
      // One friend is one person.
      if (name !== null && (held.get(name) ?? key) !== key) continue;
      const before = next.get(key);
      if (before) held.delete(before.kakaoName);
      next.delete(key);
      if (name === null) continue;
      next.set(key, { kakaoName: name, kind: check.kind });
      held.set(name, key);
    }
    setPicked(next);
  };
  const heldByOther = ({ person, candidates }: Check) => (holder.get(candidates[0].kakaoName) ?? person.key) !== person.key;
  const who = ({ person }: Check) => (
    <span className="min-w-0 flex-1 basis-56">
      <b className="text-base">{person.name}</b> <span className="text-sm text-muted">{person.last4 || "번호 없음"}</span>
      <span className="block text-sm text-body">{person.rows.map((row) => `${LEAD_KINDS[row.kind]} ${row.status}`).join(" · ")}</span>
    </span>
  );

  return (
    <dialog ref={ref} className="sheet sheet-wide" aria-label="한꺼번에 확인" onCancel={(event) => (event.preventDefault(), onClose())}>
      <div className="flex h-full flex-col">
        <h2 className="text-xl font-bold">같은 사람인지 한꺼번에 확인해요</h2>
        <p className="mt-1 text-[15px] text-body">굵은 이름이 오피스의 내 담당이고, 그 옆이 카톡 친구예요. 맞는 사람만 골라 한 번에 연결하세요.</p>
        {error && (
          <p role="alert" className="mt-3 rounded-2xl bg-warn-soft px-4 py-3 text-[15px] text-warn">
            {error} 고른 사람은 그대로 두었어요. 확인하고 다시 눌러 주세요.
          </p>
        )}
        <div className="-mx-2 mt-4 min-h-0 flex-1 space-y-6 overflow-y-auto px-2">
          {GROUPS.map(({ kind, title, note }) => {
            const some = checks.filter((check) => check.kind === kind);
            if (some.length === 0) return null;
            const allTicked = some.every((check) => chosen.has(check.person.key) || heldByOther(check));
            return (
              <section key={kind} aria-label={title}>
                <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-surface py-2">
                  <div className="mr-auto">
                    <h3 className="font-bold">
                      {title} <span className="text-accent">{some.length}명</span>
                    </h3>
                    <p className="text-sm text-muted">{note}</p>
                  </div>
                  {(kind === "sure" || kind === "name") && (
                    <button type="button" className="btn min-h-9 px-3 text-sm" onClick={() => choose(some, ({ candidates }) => (allTicked ? null : candidates[0].kakaoName))}>
                      {allTicked ? "모두 빼기" : "모두 선택"}
                    </button>
                  )}
                </div>
                <ul>
                  {some.map((check) => {
                    const { key } = check.person;
                    return (
                      <li key={key} className="border-b border-border">
                        {kind === "pick" ? (
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1 py-2.5">
                            {who(check)}
                            <div className="flex flex-1 basis-72 flex-wrap gap-1.5" role="group" aria-label={`${check.person.name} 카톡 친구`}>
                              {check.candidates.map(({ kakaoName, alike }) => {
                                const on = chosen.get(key) === kakaoName;
                                return (
                                  <button key={kakaoName} type="button" className="flex flex-col rounded-xl bg-fill px-3 py-1.5 text-left hover:bg-fill-strong disabled:opacity-40 aria-pressed:bg-foreground aria-pressed:text-white" aria-pressed={on} disabled={!on && holder.has(kakaoName)} onClick={() => choose([check], () => (on ? null : kakaoName))}>
                                    <span className="text-sm font-medium">{kakaoName}</span>
                                    <span className={`text-xs ${on ? "" : "text-muted"}`}>{!on && holder.has(kakaoName) ? "다른 사람에게 골랐어요" : ALIKE[alike]}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        ) : (
                          <label className="flex cursor-pointer flex-wrap items-center gap-x-4 gap-y-1 px-1 py-2.5">
                            <input type="checkbox" className="check" checked={chosen.has(key)} disabled={heldByOther(check)} onChange={() => choose([check], ({ candidates }) => (chosen.has(key) ? null : candidates[0].kakaoName))} />
                            {who(check)}
                            <span className="min-w-0 flex-1 basis-56 text-[15px] font-medium">
                              {check.candidates[0].kakaoName}
                              {heldByOther(check) && <span className="block text-xs font-normal text-muted">다른 사람에게 골랐어요</span>}
                            </span>
                          </label>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
        <div className="mt-4 flex gap-2">
          <button type="button" className="btn" onClick={onClose}>
            닫기
          </button>
          <button type="button" className="btn btn-primary flex-1" disabled={pending || chosen.size === 0} onClick={() => onLink([...chosen].map(([rowId, kakaoName]) => ({ rowId, kakaoName })))}>
            {chosen.size === 0 ? "연결할 사람을 골라 주세요" : `고른 ${chosen.size}명 연결하기`}
          </button>
        </div>
      </div>
    </dialog>
  );
}
