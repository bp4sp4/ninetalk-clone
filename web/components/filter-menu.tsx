"use client";

import { useEffect, useRef, useState } from "react";

export type FilterOption<T extends string | number> = { value: T; label: string };

/** A filter of which several can be chosen, like the ones on the office's lists: a button, and under it the choices to tick. */
export function FilterMenu<T extends string | number>({
  label,
  options,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  options: readonly FilterOption<T>[];
  /** Nothing chosen: everybody. */
  value: readonly T[];
  onChange: (value: T[]) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => !ref.current?.contains(event.target as Node) && setOpen(false);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const chosen = options.filter((option) => value.includes(option.value));
  return (
    <div ref={ref} className="relative" onBlur={(event) => event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && setOpen(false)}>
      <button
        ref={button}
        type="button"
        className={`chip max-w-56 gap-1.5 ${chosen.length > 0 ? "bg-accent-soft font-bold text-accent" : ""}`}
        aria-expanded={open}
        aria-label={chosen.length > 0 ? `${label}: ${chosen.map((option) => option.label).join(", ")}` : label}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <span className="truncate">{chosen.length === 0 ? label : chosen[0].label}</span>
        {chosen.length > 1 && <span>+{chosen.length - 1}</span>}
        <svg viewBox="0 0 24 24" className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div role="group" aria-label={label} className="absolute top-full left-0 z-30 mt-1.5 max-h-80 w-max max-w-72 min-w-48 overflow-y-auto rounded-2xl border border-border bg-surface p-1.5 shadow-lg">
          <label className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-xl px-2.5 text-[15px] hover:bg-fill">
            <input type="checkbox" className="check" checked={chosen.length === 0} onChange={() => onChange([])} />
            전체
          </label>
          {options.map((option) => (
            <label key={option.value} className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-[15px] hover:bg-fill">
              <input
                type="checkbox"
                className="check"
                checked={value.includes(option.value)}
                onChange={() => onChange(value.includes(option.value) ? value.filter((item) => item !== option.value) : [...value, option.value])}
              />
              <span className="min-w-0 break-words">{option.label}</span>
            </label>
          ))}
          {options.length === 0 && <p className="px-2.5 py-2 text-sm text-muted">고를 것이 없어요.</p>}
        </div>
      )}
    </div>
  );
}
