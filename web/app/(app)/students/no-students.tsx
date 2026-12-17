"use client";

import Link from "next/link";
import { NoticeBar } from "@/components/notice-bar";
import { useAction } from "@/components/use-action";
import { reloadStudents } from "@/lib/student-actions";

/** The office has no students for this token yet (or could not be asked); it says what to do about it. */
export function NoStudents({ reason }: { reason: string }) {
  const { pending, notice, setNotice, run } = useAction();
  return (
    <div className="mx-auto mt-16 max-w-md">
      <NoticeBar notice={notice} onClose={() => setNotice(null)} />
      <div className="card space-y-5 p-8">
        <div>
          <h1 className="text-[26px] leading-tight font-bold">아직 보여드릴 학생이 없어요</h1>
          <p className="mt-2 text-[15px] text-muted">{reason}</p>
        </div>
        <button type="button" className="btn btn-primary btn-big" disabled={pending} onClick={() => run(reloadStudents)}>
          {pending ? "확인하는 중…" : "다시 확인"}
        </button>
        <Link href="/compose" className="btn w-full">
          SD와 상관없이 카톡 친구에게 보내기
        </Link>
      </div>
    </div>
  );
}
