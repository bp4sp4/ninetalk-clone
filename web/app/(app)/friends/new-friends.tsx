"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { NoticeBar } from "@/components/notice-bar";
import { useAction } from "@/components/use-action";
import { addFoundFriend, checkNewFriends, dismissNewFriends, setFriendWatch } from "@/lib/actions";
import type { Group } from "@/lib/data";

const SHOWN = 10;
const POLL_MS = 1000;
/** Right after a reading ends, a click meant for "그만 찾기" must not start another one. */
const REST_MS = 1500;

export type Watch = {
  on: boolean;
  groupId: number | null;
  ready: boolean;
  /** "지금 찾기" was pressed and is not done yet. */
  asked: boolean;
  /** When the last reading was. */
  checked: string | null;
  note: string;
  /** Newest first. */
  added: { name: string; when: string }[];
  doubtful: string[];
};

/** Finds friends that are new in KakaoTalk, now or by itself, and shows what that did (lib/auto/friends.ts). */
export function NewFriends({ watch: { on, groupId, ready, asked, checked, note, added, doubtful }, groups, onAdded }: { watch: Watch; groups: Group[]; onAdded: (names: string[]) => void }) {
  const { pending, notice, setNotice, run } = useAction();
  const router = useRouter();

  const [checking, setChecking] = useState(asked);
  const [resting, setResting] = useState(false);
  useEffect(() => {
    if (!resting) return;
    const timer = setTimeout(() => setResting(false), REST_MS);
    return () => clearTimeout(timer);
  }, [resting]);
  /** New names so far, while the list is still being read. */
  const [found, setFound] = useState<{ name: string; uncertain: boolean }[]>([]);
  useEffect(() => {
    if (!checking) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      const answer = await fetch("/api/auto")
        .then((res) => res.json() as Promise<{ askedFriends?: boolean; foundFriends?: { name: string; uncertain: boolean }[] }>)
        .catch(() => null);
      if (gone) return;
      if (answer) setFound(answer.foundFriends ?? []);
      if (!answer || answer.askedFriends) {
        timer = setTimeout(look, POLL_MS);
        return;
      }
      setChecking(false);
      setResting(true);
      router.refresh();
    };
    timer = setTimeout(look, POLL_MS);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [checking, router]);

  // It works while nobody is here: show what it did when they are back.
  useEffect(() => {
    if (!on) return;
    const reload = () => router.refresh();
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [on, router]);

  const addFound = (name: string) =>
    run(
      () => addFoundFriend(name),
      () => {
        setFound((current) => current.filter((one) => one.name !== name));
        onAdded([name]);
      },
    );

  return (
    <div>
      <NoticeBar notice={notice} onClose={() => setNotice(null)} />
      <h2 className="text-[17px] font-bold">카톡에 새로 생긴 친구 찾기</h2>
      <p className="mt-1 text-sm text-body">
        {!on
          ? "카카오톡에 친구가 새로 생기면 찾아서 넣어 드려요. 쓰려면 아래를 켜 주세요."
          : ready
            ? "카카오톡에 친구를 여러 명 추가했을 때 눌러 주세요. 친구 목록을 아래부터 읽어서, 늘어난 만큼 찾으면 바로 끝나요. 친구가 많으면 몇 분 걸릴 수 있어요."
            : "먼저 한 번 눌러 주세요. 처음에는 지금 있는 친구를 기억하기만 하고, 그다음부터 새 친구를 찾아 넣어요."}
      </p>
      {on && (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
          {checking ? (
            <button type="button" className="btn" disabled={pending} onClick={() => run(() => checkNewFriends(false))}>
              그만 찾기
            </button>
          ) : (
            <button type="button" className="btn btn-primary" disabled={pending || resting} onClick={() => run(() => checkNewFriends(true), () => setChecking(true))}>
              지금 찾기
            </button>
          )}
          <p className="text-muted" role="status">
            {checking ? "친구 목록을 읽고 있어요. 끝날 때까지 카카오톡을 만지지 말아 주세요." : checked ? `마지막 확인: ${checked}` : ready ? "" : "아직 확인 전이에요."}
          </p>
        </div>
      )}

      {checking && found.length > 0 && (
        <div className="mt-4 rounded-2xl bg-fill px-4 pt-3 pb-1">
          <p className="text-[15px] font-medium">지금까지 찾은 새 이름 {found.length}개</p>
          <p className="mt-1 text-sm text-body">추가하려던 사람이 나왔으면 바로 추가하고 ‘그만 찾기’를 눌러도 돼요.</p>
          <ul className="mt-1">
            {found.slice(0, SHOWN).map(({ name, uncertain }) => (
              <li key={name} className="flex min-h-14 items-center gap-3 border-b border-border py-2 last:border-0">
                <span className="min-w-0 flex-1 text-[15px] font-medium break-words">
                  {name}
                  {uncertain && <span className="block text-sm font-normal text-warn">이름을 잘못 읽었을 수 있어요.</span>}
                </span>
                <button type="button" className="btn btn-primary" disabled={pending} aria-label={`${name} 추가`} onClick={() => addFound(name)}>
                  추가
                </button>
              </li>
            ))}
          </ul>
          {found.length > SHOWN && <p className="pb-2 text-sm text-muted">외 {found.length - SHOWN}개</p>}
        </div>
      )}
      {on && !checking && note && <p className="mt-4 text-sm text-body">{note}</p>}
      {on && doubtful.length > 0 && (
        <div className="mt-4 rounded-2xl bg-warn-soft p-4 text-sm">
          <p className="font-medium text-warn">새 친구인지 확실하지 않아 추가하지 않은 이름 {doubtful.length}개</p>
          <p className="mt-1.5 text-[15px] font-medium">{doubtful.slice(0, SHOWN).join(", ") + (doubtful.length > SHOWN ? ` 외 ${doubtful.length - SHOWN}명` : "")}</p>
          <p className="mt-1.5 text-body">원래 있던 친구가 이름을 바꿨거나, 이름을 잘못 읽었을 수 있어요. 새 친구가 맞으면 ‘이름으로 찾기’에서 찾아 추가해 주세요.</p>
          <button type="button" className="btn mt-3 bg-surface" disabled={pending} onClick={() => run(dismissNewFriends)}>
            확인했어요
          </button>
        </div>
      )}
      {on && added.length > 0 && (
        <details className="mt-4 text-sm">
          <summary className="w-fit cursor-pointer text-muted">최근에 넣은 친구 {added.length}명 보기</summary>
          <ul className="mt-2 max-h-60 overflow-y-auto rounded-2xl bg-fill px-4">
            {added.map((item) => (
              <li key={`${item.name} ${item.when}`} className="flex gap-3 border-b border-border py-2.5 last:border-0">
                <span className="min-w-0 flex-1 font-medium break-words">{item.name}</span>
                <span className="text-muted">{item.when}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="mt-6 border-t border-border pt-5">
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <h2 id="new-friends-title" className="text-[17px] font-bold">
              자동으로 찾아 넣기
            </h2>
            <p className="mt-1 text-sm text-body">PC를 3분 넘게 쓰지 않을 때 한 시간에 한 번 확인해요. 그동안 카카오톡 창이 움직일 수 있고, PC를 다시 쓰면 바로 멈춰요.</p>
          </div>
          <button type="button" role="switch" aria-checked={on} aria-labelledby="new-friends-title" className="switch" disabled={pending} onClick={() => run(() => setFriendWatch(!on, groupId))} />
        </div>
        {on && (
          <label className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            찾은 친구를 넣을 그룹
            <select className="input w-auto" value={groupId ?? ""} disabled={pending} onChange={(event) => run(() => setFriendWatch(true, Number(event.target.value) || null))}>
              <option value="">그룹에 안 넣기</option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </div>
  );
}
