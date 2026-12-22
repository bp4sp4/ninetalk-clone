"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { ActionResult } from "@/lib/actions";
import { closeFindNote, findNewFriends, stopFinding } from "@/lib/office-actions";

export type Finding = { on: boolean; done: number; total: number; note: string; ok: boolean };
const POLL_MS = 700;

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

export function FindFriendsCard({ finding, pending, run, started, close }: { finding: Finding; pending: boolean; run: (action: () => Promise<ActionResult>, onSuccess?: () => void) => void; started: () => void; close: () => void }) {
  return (
    <section className="card p-5" aria-label="새 카톡 친구 찾기">
      <div className="flex flex-wrap items-center gap-3">
        <div className="mr-auto min-w-0 flex-1 basis-72">
          <p className="text-[17px] font-bold">카톡에 새로 추가한 친구가 있나요?</p>
          <p className="mt-0.5 text-sm text-muted" role="status">
            {finding.on
              ? `카카오톡에서 찾고 있어요${finding.total > 0 ? ` (${finding.done}/${finding.total})` : ""}. 끝날 때까지 카카오톡을 만지지 말아 주세요.`
              : "아직 연결되지 않은 최근 담당 20명을 카톡 검색으로 찾아 바로 추가하고 연결해요. 친구 목록을 처음부터 읽지 않아요."}
          </p>
        </div>
        {finding.on ? (
          <button type="button" className="btn" disabled={pending} onClick={() => run(stopFinding)}>
            그만 찾기
          </button>
        ) : (
          <button type="button" className="btn btn-primary" disabled={pending} onClick={() => run(() => findNewFriends(), started)}>
            새 친구 찾기
          </button>
        )}
      </div>
      {!finding.on && finding.note && (
        <p className={`mt-3 flex items-start gap-3 rounded-2xl px-4 py-3 text-[15px] ${finding.ok ? "bg-fill" : "bg-warn-soft text-warn"}`} role="status">
          <span className="flex-1">{finding.note}</span>
          <button type="button" className="text-sm text-muted" onClick={() => run(closeFindNote, close)}>
            닫기
          </button>
        </p>
      )}
    </section>
  );
}
