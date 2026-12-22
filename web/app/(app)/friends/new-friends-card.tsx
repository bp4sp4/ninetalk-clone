"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { NoticeBar } from "@/components/notice-bar";
import { useAction } from "@/components/use-action";
import { addFoundFriend, checkNewFriends, dismissNewFriends, setFriendWatch } from "@/lib/actions";
import type { Group } from "@/lib/data";

const SHOWN = 10;
const POLL_MS = 1000;
/** Right after a reading ends, a click meant for "그만 확인하기" must not start another one. */
const REST_MS = 1500;

/** Turns the automatic adding of new KakaoTalk friends on and off, and shows what it did (lib/auto/friends.ts). */
export function NewFriendsCard({
  on,
  groupId,
  groups,
  ready,
  asked,
  checked,
  note,
  added,
  doubtful,
}: {
  on: boolean;
  groupId: number | null;
  groups: Group[];
  ready: boolean;
  /** "지금 확인" was pressed and is not done yet. */
  asked: boolean;
  /** When the last reading was. */
  checked: string | null;
  note: string;
  /** Newest first. */
  added: { name: string; when: string }[];
  doubtful: string[];
}) {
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

  return (
    <section className="card p-5" aria-labelledby="new-friends-title">
      <NoticeBar notice={notice} onClose={() => setNotice(null)} />
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h2 id="new-friends-title" className="text-[17px] font-bold">
            새 카톡 친구 자동 추가
          </h2>
          <p className="mt-1 text-sm text-body">
            PC를 3분 넘게 쓰지 않을 때 카카오톡을 한 시간에 한 번 확인해, 켠 뒤에 새로 생긴 친구만 추가합니다. 확인하는 동안 카카오톡 창이 열리거나 움직일 수 있고, PC를 다시 쓰면 바로 멈춥니다. PC를 계속 쓰는 날에는 ‘지금 확인’을 누르세요. 오피스 담당이면 ‘오피스’ 화면의 ‘새 친구 찾기’가 훨씬 빨라요.
          </p>
        </div>
        <button type="button" role="switch" aria-checked={on} aria-labelledby="new-friends-title" className="switch" disabled={pending} onClick={() => run(() => setFriendWatch(!on, groupId))} />
      </div>
      {on && (
        <div className="mt-4 space-y-3 border-t border-border pt-4 text-sm">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex items-center gap-2 font-medium">
              새 친구를 넣을 그룹
              <select className="input w-auto" value={groupId ?? ""} disabled={pending} onChange={(event) => run(() => setFriendWatch(true, Number(event.target.value) || null))}>
                <option value="">그룹에 안 넣기</option>
                {groups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.label}
                  </option>
                ))}
              </select>
            </label>
            <span className="text-muted">{checked ? `마지막 확인: ${checked}` : ready ? "" : "아직 확인 전이에요."}</span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {checking ? (
              <button type="button" className="btn" disabled={pending} onClick={() => run(() => checkNewFriends(false))}>
                그만 확인하기
              </button>
            ) : (
              <button type="button" className="btn btn-primary" disabled={pending || resting} onClick={() => run(() => checkNewFriends(true), () => setChecking(true))}>
                지금 확인
              </button>
            )}
            <p className="text-body" role="status">
              {checking
                ? "카카오톡 친구 목록을 읽고 있어요. 끝날 때까지 카카오톡을 만지지 말아 주세요."
                : ready
                  ? "카톡에 친구를 새로 추가했으면 눌러 주세요. 새 이름이 보이는 대로 여기에 떠서, 끝까지 기다리지 않고 추가할 수 있어요."
                  : "지금 한 번 눌러 두세요. 처음에는 지금 있는 친구를 기억하기만 하고, 그다음부터 새 친구를 추가합니다."}
            </p>
          </div>
          {checking && found.length > 0 && (
            <div className="rounded-2xl bg-fill p-3">
              <p className="font-medium">지금까지 찾은 새 이름 {found.length}개</p>
              <p className="mt-1 text-body">추가하려던 사람이 나왔으면 바로 추가하고 ‘그만 확인하기’를 누르세요.</p>
              <ul className="mt-2 space-y-1.5">
                {found.slice(0, SHOWN).map(({ name, uncertain }) => (
                  <li key={name} className="flex items-center gap-3 rounded-xl bg-surface py-1.5 pr-1.5 pl-3">
                    <span className="min-w-0 flex-1 font-medium break-words">
                      {name}
                      {uncertain && <span className="ml-2 text-warn">이름을 잘못 읽었을 수 있어요</span>}
                    </span>
                    <button type="button" className="btn btn-primary min-h-9 px-3" disabled={pending} onClick={() => run(() => addFoundFriend(name), () => setFound((current) => current.filter((one) => one.name !== name)))}>
                      추가
                    </button>
                  </li>
                ))}
              </ul>
              {found.length > SHOWN && <p className="mt-2 text-muted">외 {found.length - SHOWN}개</p>}
            </div>
          )}
          {!checking && note && <p className="text-body">{note}</p>}
          {doubtful.length > 0 && (
            <div className="rounded-2xl bg-warn-soft p-3">
              <p className="font-medium text-warn">새 친구인지 확실하지 않아 추가하지 않은 이름 {doubtful.length}개</p>
              <p className="mt-1 text-body">원래 있던 친구가 이름을 바꿨거나, 이름을 잘못 읽었을 수 있어요.</p>
              <p className="mt-1 font-medium">{doubtful.slice(0, SHOWN).join(", ") + (doubtful.length > SHOWN ? ` 외 ${doubtful.length - SHOWN}명` : "")}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Link href="/friends/import" className="btn bg-surface">
                  불러와서 확인하기
                </Link>
                <button type="button" className="btn bg-surface" disabled={pending} onClick={() => run(dismissNewFriends)}>
                  추가 안 하기
                </button>
              </div>
            </div>
          )}
          {added.length > 0 && (
            <p className="text-body">
              <strong className="font-medium text-foreground">최근 자동 추가:</strong>{" "}
              {added.slice(0, SHOWN).map((item) => `${item.name} (${item.when})`).join(", ") + (added.length > SHOWN ? ` 외 ${added.length - SHOWN}명` : "")}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
