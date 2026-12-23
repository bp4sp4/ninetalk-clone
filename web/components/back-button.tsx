"use client";

import { useRouter } from "next/navigation";
import { useSyncExternalStore } from "react";
import { PAGE_NAMES } from "./nav-links";

// The browser's own list of the pages before and after this one. TypeScript does not know it yet.
type History = EventTarget & { currentEntry: { index: number } | null; entries: () => { url: string | null }[] };
const history = () => (window as unknown as { navigation?: History }).navigation;

/** Pages that belong to another one: from there it goes on also when they were the first page opened. */
const PARENTS: Record<string, string> = { "/friends/import": "/friends", "/friends?add": "/friends", "/compose": "/students" };

const nameOf = (path: string) => PAGE_NAMES[path] ?? "";
const pathOf = (url: string | null | undefined) => {
  if (!url) return "";
  const { pathname, searchParams } = new URL(url);
  return pathname === "/friends" && searchParams.has("add") ? "/friends?add" : pathname;
};

/** "back /groups": there is a page of the app before this one; "to /friends": only the page it belongs to; "": neither. */
function snapshot(): string {
  // The desktop app always has it; an older browser goes to the page this one belongs to.
  const index = history()?.currentEntry?.index ?? 0;
  const before = index > 0 ? pathOf(history()?.entries()[index - 1]?.url) : "";
  if (nameOf(before)) return `back ${before}`;
  const parent = PARENTS[pathOf(window.location.href)];
  return parent ? `to ${parent}` : "";
}

function subscribe(changed: () => void) {
  const pages = history();
  pages?.addEventListener("currententrychange", changed);
  window.addEventListener("popstate", changed);
  return () => {
    pages?.removeEventListener("currententrychange", changed);
    window.removeEventListener("popstate", changed);
  };
}

/** On every page, once there is somewhere to go back to. */
export function BackButton() {
  const router = useRouter();
  const [how, path] = useSyncExternalStore(subscribe, snapshot, () => "").split(" ");
  if (!path) return null;
  return (
    <button type="button" className="btn -mt-1 mb-3 -ml-1 bg-transparent pr-4 pl-2 hover:bg-fill-strong" aria-label={`뒤로 가기: ${nameOf(path)}`} onClick={() => (how === "back" ? router.back() : router.replace(path))}>
      <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M15 5l-7 7 7 7" />
      </svg>
      뒤로 <span className="font-normal text-muted">· {nameOf(path)}</span>
    </button>
  );
}
