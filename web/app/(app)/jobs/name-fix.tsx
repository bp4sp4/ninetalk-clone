"use client";

import { useEffect, useRef, useState } from "react";
import type { useConfirm } from "@/components/confirm-sheet";
import { useAction } from "@/components/use-action";
import { correctName, isOtherFriend, type SentTo } from "@/lib/actions";
import type { Looked } from "@/lib/look";
import { callName } from "@/lib/payers";

const SHOWN = 5;
const post = (body: { query: string } | { stop: true }) => fetch("/api/look", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Corrects the KakaoTalk name of somebody who did not get a message: typed, or picked from what KakaoTalk finds. */
export function NameFix({ person, ask, busy, onClose }: { person: SentTo; ask: ReturnType<typeof useConfirm>["ask"]; /** KakaoTalk is needed for a send. */ busy: boolean; onClose: () => void }) {
  const { pending, notice, setNotice, run } = useAction();
  const [name, setName] = useState(person.byName ? "" : person.name);
  const [looking, setLooking] = useState(false);
  const [outcome, setOutcome] = useState<Looked | null>(null);
  // The number stays when somebody adds a word to the name.
  const query = /\d{4}/.exec(person.name)?.[0] ?? callName(person.name);

  const searching = useRef(false);
  useEffect(
    () => () => {
      if (searching.current) post({ stop: true }).catch(() => {});
    },
    [],
  );
  const look = async () => {
    if (searching.current) return;
    searching.current = true;
    setLooking(true);
    setOutcome(null);
    setNotice(null);
    const answer = await post({ query })
      .then((res) => (res.ok ? (res.json() as Promise<Looked>) : Promise.reject()))
      .catch((): Looked => ({ hits: [], unreadable: 0, problem: "찾지 못했어요. 잠시 뒤 다시 눌러 주세요." }));
    searching.current = false;
    setLooking(false);
    // Of several people with this number, those with the same name first.
    const called = callName(person.name);
    setOutcome({ ...answer, hits: [...answer.hits].sort((a, b) => Number(b.name.includes(called)) - Number(a.name.includes(called))) });
  };

  const save = async (wanted: string) => {
    const to = wanted.trim();
    if (!to) return;
    // Somebody else with the same number would get this person's messages from now on.
    if (callName(to) !== callName(person.name) && !(await ask({ title: "다른 사람 이름일 수 있어요", body: `‘${person.name}’에게 갈 카톡이 앞으로 ‘${to}’에게 갑니다.\n\n같은 사람이 맞나요?`, yes: "같은 사람이에요" }))) return;
    const other = await isOtherFriend(person.id, to).catch(() => null);
    if (other === null) return setNotice({ tone: "error", text: "확인하지 못했어요. 다시 눌러 주세요." });
    if (other && !(await ask({ title: "이 이름의 카톡 친구가 이미 있어요", body: `‘${person.name}’과 ‘${to}’이(가) 같은 사람이면 하나로 합칩니다. 그룹과 메모는 합쳐서 남겨요.\n\n다른 사람이면 닫아 주세요.`, yes: "하나로 합치기" }))) return;
    run(() => correctName(person.id, to, other), onClose);
  };

  const hits = outcome?.hits.filter((hit) => hit.name !== person.name || person.byName) ?? [];
  return (
    <div className="mb-3 ml-4 rounded-2xl bg-surface p-3.5">
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          save(name);
        }}
      >
        <input className="input min-w-60 flex-1" aria-label={`${person.name}의 카톡 이름`} placeholder="카카오톡에 보이는 이름 그대로" autoFocus maxLength={50} value={name} onChange={(event) => setName(event.target.value)} />
        <button type="submit" className="btn btn-primary" disabled={pending || !name.trim() || (name.trim() === person.name && !person.byName)}>
          저장
        </button>
        <button type="button" className="btn" onClick={onClose}>
          취소
        </button>
      </form>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted">
        {looking ? (
          <>
            <button type="button" className="btn min-h-9 px-3 text-sm" onClick={() => post({ stop: true }).catch(() => {})}>
              그만 찾기
            </button>
            <span role="status">카톡에서 ‘{query}’ 찾는 중이에요. 잠깐 카카오톡을 만지지 말아 주세요.</span>
          </>
        ) : (
          <>
            <button type="button" className="btn min-h-9 px-3 text-sm" disabled={busy || pending} onClick={look}>
              카톡에서 지금 이름 찾기
            </button>
            <span>‘{query}’(으)로 찾아서 고르기만 하면 돼요.</span>
          </>
        )}
      </div>
      {notice?.tone === "error" && <p className="mt-2 text-sm text-danger" role="alert">{notice.text}</p>}
      {outcome?.problem && <p className="mt-2 text-sm text-warn" role="status">{outcome.problem}</p>}
      {outcome && !outcome.problem && hits.length === 0 && (
        <p className="mt-2 text-sm text-body" role="status">
          {outcome.hits.length > 0 ? "카톡에도 지금 이름 그대로 있어요. 이름 문제가 아닐 수 있으니 채팅방을 한 번 열어 본 뒤 다시 보내 주세요." : `카톡에서 ‘${query}’ 친구를 찾지 못했어요. 친구로 추가돼 있는지 확인해 주세요.`}
        </p>
      )}
      {hits.length > 0 && (
        <ul className="mt-2" aria-label="카톡에서 찾은 이름">
          {hits.slice(0, SHOWN).map((hit) => (
            <li key={hit.name} className="flex min-h-12 items-center gap-3 border-t border-border py-1.5">
              <span className="min-w-0 flex-1 text-[15px] font-medium break-words">
                {hit.name}
                {hit.count > 1 && <span className="block text-sm font-normal text-warn">카톡에 같은 이름이 {hit.count}명이라 보낼 수 없어요. 카톡에서 이름을 다르게 바꿔 주세요.</span>}
                {hit.uncertain && <span className="block text-sm font-normal text-warn">이름을 잘못 읽었을 수 있어요. 카톡과 비교해 고친 뒤 저장해 주세요.</span>}
              </span>
              {hit.count > 1 ? null : (
                <button type="button" className="btn min-h-9 px-3 text-sm" aria-label={`${hit.name} ${hit.uncertain ? "가져와서 확인" : "이 이름으로 저장"}`} disabled={pending} onClick={() => (hit.uncertain ? setName(hit.name) : save(hit.name))}>
                  {hit.uncertain ? "가져와서 확인" : "이 이름으로 저장"}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {hits.length > SHOWN && <p className="mt-1 text-sm text-muted">외 {hits.length - SHOWN}명이 더 있어요. 위에 직접 적어 주세요.</p>}
    </div>
  );
}
