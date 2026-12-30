"use client";

import { useEffect, useRef, useState } from "react";
import { MEMO_LENGTH, MEMO_MOST } from "@/lib/leads";

const SHOWN = 5;

/** The same memo and the same day to get in touch for everybody picked, saved in the office. */
export function MemoSheet({ names, today, pending, error, onClose, onSave }: { names: string[]; today: string; pending: boolean; error: string | null; onClose: () => void; onSave: (content: string, date: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [content, setContent] = useState("");
  const [date, setDate] = useState("");
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  const tooMany = names.length > MEMO_MOST;
  return (
    <dialog ref={ref} className="sheet" aria-labelledby="memo-title" onCancel={(event) => (event.preventDefault(), !pending && onClose())}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSave(content, date);
        }}
      >
        <h2 id="memo-title" className="text-xl font-bold">
          {names.length}명 메모·연락 예정일
        </h2>
        <p className="mt-1 text-[15px] text-body">
          {names.slice(0, SHOWN).join(", ")}
          {names.length > SHOWN && ` 외 ${names.length - SHOWN}명`}
        </p>
        <label className="mt-4 block text-sm font-medium">
          메모
          <textarea className="input mt-1.5 min-h-28 font-normal" maxLength={MEMO_LENGTH} placeholder="예) 12월 개강 안내 카톡 보냄" autoFocus value={content} onChange={(event) => setContent(event.target.value)} />
        </label>
        <label className="mt-4 block text-sm font-medium">
          다음 연락 예정일
          <input type="date" className="input mt-1.5 font-normal" min={today} value={date} onChange={(event) => setDate(event.target.value)} />
        </label>
        <p className="mt-2 text-sm text-muted">둘 중 하나만 적어도 돼요. 오피스에 바로 저장되고, 신청이 여러 개인 사람은 가장 최근 신청에 남아요.</p>
        {(error || tooMany) && (
          <p className="mt-3 rounded-2xl bg-danger-soft px-4 py-3 text-[15px] text-danger" role="alert">
            {tooMany ? `한 번에 ${MEMO_MOST}명까지 저장할 수 있어요. 고른 사람을 줄여 주세요.` : error}
          </p>
        )}
        <div className="mt-6 flex gap-2">
          <button type="button" className="btn min-h-13 flex-1 rounded-2xl" disabled={pending} onClick={onClose}>
            닫기
          </button>
          <button type="submit" className="btn btn-primary min-h-13 flex-1 rounded-2xl font-bold" disabled={pending || tooMany || (!content.trim() && !date)}>
            {pending ? "저장 중…" : `${names.length}명 저장`}
          </button>
        </div>
      </form>
    </dialog>
  );
}
