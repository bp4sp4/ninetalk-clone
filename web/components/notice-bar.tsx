"use client";

import type { Notice } from "./use-action";

export function NoticeBar({ notice, onClose }: { notice: Notice; onClose: () => void }) {
  if (!notice) return null;
  return (
    <div
      role={notice.tone === "error" ? "alert" : "status"}
      className={`mb-4 flex items-start justify-between gap-3 rounded-2xl px-4 py-3 text-[15px] ${
        notice.tone === "error" ? "bg-danger-soft text-danger" : "bg-ok-soft text-ok"
      }`}
    >
      <span>{notice.text}</span>
      <button type="button" onClick={onClose} className="shrink-0 opacity-60 hover:opacity-100" aria-label="닫기">
        ✕
      </button>
    </div>
  );
}
