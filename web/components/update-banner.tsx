"use client";

import { useEffect, useState } from "react";
import type { Update } from "@/lib/update";

/** The server asks the download page only every few hours (app/api/update). */
const POLL_MS = 30 * 60_000;

/** desktop/update/index.js */
type AppState = { phase: "idle" | "downloading" | "ready" | "installing" | "failed"; version: string; percent: number };
declare global {
  interface Window {
    /** Only in the desktop app (desktop/update/preload.js). state() is null where it cannot update itself. */
    appUpdate?: { state(): Promise<AppState | null>; start(version: string): Promise<AppState | null>; install(): Promise<AppState | null>; onState(callback: (state: AppState) => void): () => void };
  }
}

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

  // The app itself downloads and installs it (Windows, desktop/update); null: only a download link.
  const [app, setApp] = useState<AppState | null>(null);
  useEffect(() => {
    const bridge = window.appUpdate;
    if (!bridge) return;
    bridge.state().then(setApp, () => undefined);
    return bridge.onState(setApp);
  }, []);

  const working = app !== null && app.phase !== "idle" && app.phase !== "failed";
  if (!update || (update.version === closed && !working)) return null;
  const ask = (call: Promise<AppState | null>) => void call.then((next) => next && setApp(next), () => undefined);
  return (
    <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-accent-soft px-5 py-4 text-[15px] font-medium text-[#1957c2]">
      <span className="mr-auto min-w-0">
        {app?.phase === "downloading"
          ? `새 버전을 받는 중이에요 (${app.percent}%)`
          : app?.phase === "ready"
            ? `새 버전(${app.version})을 설치할 준비가 됐어요`
            : app?.phase === "installing"
              ? "프로그램을 닫고 새 버전을 설치해요"
              : `새 버전이 나왔습니다 (${update.version})`}
        <span className="block text-sm font-normal">
          {app === null
            ? "파일을 받은 뒤 한평생톡을 먼저 종료하고, 받은 파일을 열어 설치해 주세요."
            : app.phase === "downloading"
              ? "그동안 하던 일을 계속하셔도 돼요."
              : app.phase === "failed"
                ? "받지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요."
                : app.phase === "idle"
                  ? "누르면 바로 받아요. 설치는 다 받은 뒤에 한 번 더 물어봐요."
                  : "프로그램이 꺼졌다가 1분쯤 뒤 저절로 다시 켜져요. 쓰던 문구는 먼저 보내거나 저장해 주세요."}
        </span>
      </span>
      {app === null ? (
        // Opens in the user's browser, which downloads it (desktop/main.js setWindowOpenHandler).
        <a href={update.url} target="_blank" rel="noreferrer" className="btn btn-primary">
          받기
        </a>
      ) : app.phase === "ready" ? (
        <button type="button" className="btn btn-primary" onClick={() => ask(window.appUpdate!.install())}>
          설치하고 다시 켜기
        </button>
      ) : (
        !working && (
          <button type="button" className="btn btn-primary" onClick={() => ask(window.appUpdate!.start(update.version))}>
            {app.phase === "failed" ? "다시 받기" : "지금 업데이트"}
          </button>
        )
      )}
      {!working && (
        <button type="button" className="btn bg-surface" onClick={() => setClosed(update.version)}>
          나중에
        </button>
      )}
    </div>
  );
}
