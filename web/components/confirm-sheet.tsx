"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

type Question = { title: string; body?: string; yes: string; no?: string; /** Somewhere to go first; it answers "no". */ link?: { href: string; label: string } };
type Asked = Question & { answer: (yes: boolean) => void };

/** One question with two buttons. `ask` resolves to the answer; closing it any other way is "no". */
export function useConfirm(): { ask: (question: Question) => Promise<boolean>; /** Takes the question back: "no". */ dismiss: () => void; sheet: ReactNode } {
  const [asked, setAsked] = useState<Asked | null>(null);
  const ref = useRef<HTMLDialogElement>(null);
  // A question still open when the page goes away counts as "no", so nobody waits for it forever. The page may only be
  // hidden and come back with its state: the question must be gone by then.
  const open = useRef<Asked | null>(null);
  const dismiss = useCallback(() => {
    open.current?.answer(false);
    open.current = null;
    setAsked(null);
  }, []);
  useEffect(() => dismiss, [dismiss]);

  const ask = useCallback(
    (question: Question) =>
      new Promise<boolean>((resolve) => {
        open.current?.answer(false);
        const next = { ...question, answer: resolve };
        open.current = next;
        setAsked(next);
      }),
    [],
  );
  useEffect(() => {
    const dialog = ref.current;
    if (!asked || !dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, [asked]);

  const close = (yes: boolean) => {
    open.current = null;
    asked?.answer(yes);
    setAsked(null);
  };
  return {
    ask,
    dismiss,
    sheet: asked && (
      <dialog
        ref={ref}
        className="sheet"
        aria-labelledby="sheet-title"
        onCancel={(event) => {
          event.preventDefault();
          close(false);
        }}
      >
        <h2 id="sheet-title" className="text-xl leading-snug font-bold whitespace-pre-line">
          {asked.title}
        </h2>
        {asked.body && <p className="mt-2 text-[15px] leading-relaxed whitespace-pre-line text-body">{asked.body}</p>}
        {asked.link && (
          <Link href={asked.link.href} className="btn mt-3 w-full text-accent" onClick={() => close(false)}>
            {asked.link.label}
          </Link>
        )}
        <div className="mt-6 flex gap-2">
          <button type="button" className="btn min-h-13 flex-1 rounded-2xl" onClick={() => close(false)}>
            {asked.no ?? "닫기"}
          </button>
          <button type="button" className="btn btn-primary min-h-13 flex-1 rounded-2xl font-bold" onClick={() => close(true)}>
            {asked.yes}
          </button>
        </div>
      </dialog>
    ),
  };
}
