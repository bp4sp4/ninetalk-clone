"use client";

import { NoticeBar } from "@/components/notice-bar";
import { useAction } from "@/components/use-action";
import { reloadLeads } from "@/lib/office-actions";

export function NoLeads({ reason }: { reason: string }) {
  const { pending, notice, setNotice, run } = useAction();
  return (
    <div className="mx-auto mt-10 max-w-md">
      <NoticeBar notice={notice} onClose={() => setNotice(null)} />
      <div className="card space-y-5 p-8">
        <div>
          <h2 className="text-xl font-bold">오피스 담당 목록을 아직 못 받았어요</h2>
          <p className="mt-2 text-[15px] text-muted">{reason}</p>
        </div>
        <button type="button" className="btn btn-primary btn-big" disabled={pending} onClick={() => run(reloadLeads)}>
          {pending ? "확인하는 중…" : "다시 확인"}
        </button>
      </div>
    </div>
  );
}
