"use client";

import { useEffect, useState } from "react";
import type { Update } from "@/lib/update";

/** The server asks the download page only every few hours (app/api/update). */
const POLL_MS = 30 * 60_000;

/** On every page: a newer version of the app is out. Closing it hides that version until the app is started again. */
export function UpdateBanner() {
  const [update, setUpdate] = useState<Update | null>(null);
  const [closed, setClosed] = useState("");
  useEffect(() => {
    let stopped = false;
    const poll = () =>
      fetch("/api/update", { cache: "no-store" })
        .then((res) => (res.ok ? (res.json() as Promise<{ update: Update | null }>) : null))
        .then((next) => {
          if (!stopped && next) setUpdate(next.update);
        })
        .catch(() => undefined); // the app is closing or restarting
    poll();
    const timer = setInterval(poll, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, []);

  if (!update || update.version === closed) return null;
  return (
    <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-accent-soft px-5 py-4 text-[15px] font-medium text-[#1957c2]">
      <span className="mr-auto">
        새 버전이 나왔습니다 ({update.version})
        <span className="block text-sm font-normal">파일을 받은 뒤 한평생톡을 먼저 종료하고, 받은 파일을 열어 설치해 주세요.</span>
      </span>
      {/* Opens in the user's browser, which downloads it (desktop/main.js setWindowOpenHandler). */}
      <a href={update.url} target="_blank" rel="noreferrer" className="btn btn-primary">
        받기
      </a>
      <button type="button" className="btn bg-surface" onClick={() => setClosed(update.version)}>
        나중에
      </button>
    </div>
  );
}
