"use client";

import { useEffect, useRef, useState } from "react";
import { historyOf, type Sent } from "@/lib/actions";
import { certainlyNot, SEND_ERROR_LABELS } from "@/lib/daemon";
import { splitMessages } from "@/lib/message";

// SQLite datetime('now') is UTC without a zone suffix.
export const formatTime = (value: string) => new Date(`${value.replace(" ", "T")}Z`).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" });

const LABEL = { pending: "대기 중", sent: "보냄", failed: "실패" } as const;
/** How one person's message ended. A failure that may have arrived says so: sent again, it could come twice. */
export const sentLabel = (row: { status: keyof typeof LABEL; error: string | null }) => (row.status === "failed" && !certainlyNot(row) ? "갔는지 확인 필요" : LABEL[row.status]);
export const SENT_STYLE = { pending: "bg-warn-soft text-warn", sent: "bg-ok-soft text-ok", failed: "bg-danger-soft text-danger" } as const;
export const reasonOf = (error: string | null) => (error ? (SEND_ERROR_LABELS[error] ?? error) : "");

/** A text as it went out: each message in a bubble of its own. */
export function Messages({ text, className }: { text: string; className: string }) {
  const messages = splitMessages(text);
  return (messages.length > 0 ? messages : ["(문구 없음)"]).map((message, index) => (
    <p key={index} className={`text-[15px] leading-relaxed break-words whitespace-pre-wrap ${className}`}>
      {message}
    </p>
  ));
}

/** What was sent to one KakaoTalk friend (or one student) from this app. */
export function HistorySheet({ name, studentId, onClose }: { name: string; studentId?: number; onClose: () => void }) {
  const [rows, setRows] = useState<Sent[] | "failed" | null>(null);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    let gone = false;
    historyOf(name, studentId).then(
      (found) => !gone && setRows(found),
      () => !gone && setRows("failed"),
    );
    return () => {
      gone = true;
    };
  }, [name, studentId]);
  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby="history-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id="history-title" className="text-xl leading-snug font-bold break-words">
        {name} <span className="text-base font-normal text-muted">보낸 내역</span>
      </h2>
      <ul className="mt-4 max-h-[60vh] space-y-3 overflow-y-auto">
        {Array.isArray(rows) &&
          rows.map((row) => (
            <li key={row.id} className="rounded-2xl bg-fill p-3.5">
              <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
                <span className={`tag ${SENT_STYLE[row.status]}`}>{sentLabel(row)}</span>
                {formatTime(row.at)}
                {row.files > 0 && ` · 첨부 ${row.files}개`}
              </p>
              {row.error && <p className="mt-1 text-sm text-danger">{reasonOf(row.error)}</p>}
              <Messages text={row.text} className="mt-1.5 rounded-xl bg-surface px-3 py-2" />
            </li>
          ))}
        {!Array.isArray(rows) && <li className="py-8 text-center text-[15px] text-muted">{rows === null ? "불러오는 중…" : "불러오지 못했습니다. 닫고 다시 눌러 주세요."}</li>}
        {Array.isArray(rows) && rows.length === 0 && <li className="py-8 text-center text-[15px] text-muted">이 앱에서 보낸 카톡이 아직 없어요.</li>}
      </ul>
      <button type="button" className="btn mt-4 w-full" onClick={onClose}>
        닫기
      </button>
    </dialog>
  );
}
