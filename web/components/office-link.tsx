"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useConfirm } from "@/components/confirm-sheet";
import { NoticeBar } from "@/components/notice-bar";
import type { Notice } from "@/components/use-action";
import { openFromOffice } from "@/lib/office-actions";
import { handPick, putLook } from "@/lib/pick";

type OfficeLinkData = { rows: string[]; text: string | null };
declare global {
  interface Window {
    /** Set by the desktop app (desktop/link.js): what 「한평생톡으로 보내기」 in the office handed over, once. */
    appLink?: { take(): Promise<OfficeLinkData | null>; onArrive(callback: () => void): () => void };
  }
}

const someNames = (names: string[]) => `${names.slice(0, 3).map((name) => `${name}님`).join(", ")}${names.length > 3 ? ` 외 ${names.length - 3}명` : ""}`;

/** Opens the writing page with the people picked in the office. Nothing is sent: that takes the buttons of that page. */
export function OfficeLink() {
  const router = useRouter();
  const { ask, dismiss, sheet } = useConfirm();
  const [notice, setNotice] = useState<Notice>(null);
  const [looking, setLooking] = useState(false);
  const latest = useRef(0);

  const open = async ({ rows, text: textId }: OfficeLinkData) => {
    const turn = ++latest.current;
    dismiss(); // a question about the people of the press before
    setNotice(null);
    setLooking(true);
    const answer = await openFromOffice(rows, textId).catch(() => ({ ok: false as const, error: "오피스에서 고른 사람을 불러오지 못했습니다. 오피스에서 다시 눌러 주세요." }));
    if (turn !== latest.current) return; // another press came meanwhile
    setLooking(false);
    if (!answer.ok) return setNotice({ tone: "error", text: answer.error });
    const { friends, unlinked, unknown, text, writePage } = answer.opened;
    const others = unknown > 0 ? `${unlinked.length > 0 ? "\n" : ""}${unknown}명은 내 담당 목록에 없어 뺐어요.` : "";
    if (friends.length === 0) {
      if (unlinked.length === 0) return setNotice({ tone: "error", text: "고른 사람이 내 담당 목록에 없습니다. 이 PC의 한평생톡과 오피스에 같은 사람으로 로그인했는지 확인해 주세요." });
      if (!(await ask({ title: "아직 카톡 친구와 연결되지 않았어요", body: `${someNames(unlinked)}은 어느 카톡 친구인지 몰라 보낼 수 없어요. 오피스 화면에서 카톡 친구를 연결한 뒤 다시 눌러 주세요.${others}`, yes: "연결하러 가기" }))) return;
      putLook(unlinked[0]);
      return router.push("/office");
    }
    if ((unlinked.length > 0 || unknown > 0) && !(await ask({ title: `${friends.length}명에게만 쓸 수 있어요`, body: `${unlinked.length > 0 ? `${someNames(unlinked)}은 카톡 친구와 연결되지 않아 뺐어요.` : ""}${others}`, yes: `${friends.length}명에게 쓰기` }))) return;
    if (!handPick({ groupId: null, title: "오피스에서 고른 사람", friends, ...(text !== null && { text }) }, writePage)) router.push(writePage);
  };
  const look = useEffectEvent(async () => {
    const link = await window.appLink?.take().catch(() => null);
    if (link) await open(link);
  });
  useEffect(() => {
    const now = () => void look();
    now();
    window.addEventListener("focus", now);
    const stop = window.appLink?.onArrive(now);
    return () => {
      window.removeEventListener("focus", now);
      stop?.();
    };
  }, []);

  return (
    <>
      {sheet}
      {looking && (
        <p className="mb-4 rounded-2xl bg-accent-soft px-4 py-3 text-[15px]" role="status">
          오피스에서 고른 사람을 확인하고 있어요…
        </p>
      )}
      <NoticeBar notice={notice} onClose={() => setNotice(null)} />
    </>
  );
}
