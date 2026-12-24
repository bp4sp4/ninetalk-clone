"use client";

import { useEffect, useRef, useState } from "react";
import { markVersionSeen } from "@/lib/actions";
import type { Change } from "@/lib/changelog";

const dayOf = (date: string) => `${date.slice(0, 4)}년 ${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일`;

function Points({ change }: { change: Change }) {
  return (
    <ul className="mt-1.5 list-disc space-y-1.5 pl-5 text-[15px] leading-relaxed text-body">
      {change.points.map((point) => (
        <li key={point}>{point}</li>
      ))}
    </ul>
  );
}

/** The version in the menu. It opens the list of all updates; after an update what is new opens by itself, once. */
export function WhatsNew({ version, news, all }: { /** "" when it is not the desktop app. */ version: string; news: readonly Change[]; all: readonly Change[] }) {
  const [open, setOpen] = useState<"news" | "all" | null>(news.length > 0 ? "news" : null);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, [open]);

  const read = () => void markVersionSeen().catch(() => undefined); // it only comes up once more then
  const close = () => {
    if (open === "news") read();
    setOpen(null);
  };
  return (
    <>
      <button type="button" className="px-1 text-xs text-muted underline-offset-2 hover:text-foreground hover:underline" onClick={() => setOpen("all")}>
        {version && `버전 ${version} · `}업데이트 이력
      </button>
      {open && (
        <dialog
          ref={ref}
          className="sheet"
          aria-labelledby="whats-new-title"
          onCancel={(event) => {
            event.preventDefault();
            close();
          }}
        >
          <h2 id="whats-new-title" className="text-xl font-bold">
            {open === "news" ? "바뀐 점" : "업데이트 이력"}
          </h2>
          {open === "news" && <p className="mt-1 text-[15px] text-muted">한평생톡이 {version} 버전으로 업데이트됐어요.</p>}
          <div className="mt-4 max-h-[60vh] space-y-5 overflow-y-auto pr-1" tabIndex={0}>
            {(open === "news" ? news : all).map((change) => (
              <section key={change.version}>
                {(open === "all" || news.length > 1) && (
                  <h3 className="flex items-baseline gap-2 font-bold">
                    {change.version}
                    <span className="text-sm font-normal text-muted">{dayOf(change.date)}</span>
                    {change.version === version && <span className="tag bg-accent-soft text-accent">지금 버전</span>}
                  </h3>
                )}
                <Points change={change} />
              </section>
            ))}
          </div>
          <div className="mt-5 flex gap-2">
            {open === "news" && (
              <button
                type="button"
                className="btn min-h-13 rounded-2xl"
                onClick={() => {
                  read();
                  setOpen("all");
                }}
              >
                지난 업데이트
              </button>
            )}
            <button type="button" className="btn btn-primary min-h-13 flex-1 rounded-2xl font-bold" onClick={close}>
              {open === "news" ? "확인했어요" : "닫기"}
            </button>
          </div>
        </dialog>
      )}
    </>
  );
}
