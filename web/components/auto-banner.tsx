"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { koreanDate, RULE_INFO, withObject } from "@/lib/auto/rules";
import type { AutoStatus } from "@/lib/auto/status";

const POLL_MS = 15_000;
const SEEN_KEY = "ninetalk-auto-seen";

/** True when it is certain the notice will not go out. */
export async function cancelAutoRun(id: number): Promise<boolean> {
  const answer = await fetch("/api/auto", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cancel: id }) })
    .then((res) => res.json() as Promise<{ canceled?: boolean }>)
    .catch(() => null);
  return answer?.canceled === true;
}

const seenRuns = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
};

/** On every page: what is about to go out by itself (with a way to stop it), and what needs a person. */
export function AutoBanner() {
  const pathname = usePathname();
  const [status, setStatus] = useState<AutoStatus | null>(null);
  const [round, setRound] = useState(0);
  const [failed, setFailed] = useState(false);
  const [seen, setSeen] = useState<string[]>([]);
  useEffect(() => {
    let stopped = false;
    const poll = () =>
      fetch("/api/auto", { cache: "no-store" })
        .then((res) => (res.ok ? (res.json() as Promise<AutoStatus>) : null))
        .then((next) => {
          if (stopped || !next) return;
          setSeen(seenRuns());
          setStatus(next);
        })
        .catch(() => undefined); // the app is closing or restarting
    poll();
    const timer = setInterval(poll, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [round]);

  if (!status) return null;
  // Closing it hides this very problem, not the next one of the same notice.
  const keyOf = (run: AutoStatus["attention"][number]) => [run.kind, run.date, run.status, run.sendAt, run.jobId, run.note].join(":");
  const attention = status.attention.filter((run) => !seen.includes(keyOf(run)));
  if (status.upcoming.length + attention.length === 0 && !status.problem) return null;
  return (
    <div className="mb-4 space-y-2">
      {status.problem && (
        <div role="alert" className="rounded-2xl bg-danger-soft px-5 py-4 text-[15px] font-medium text-danger">
          자동발송이 멈춰 있습니다: {status.problem}
        </div>
      )}
      {status.upcoming.map((run) => (
        <div key={run.id} role="status" className="flex flex-wrap items-center gap-3 rounded-2xl bg-accent-soft px-5 py-4 text-[15px] font-medium text-[#1957c2]">
          <span className="mr-auto">
            {run.status === "sending"
              ? `${withObject(RULE_INFO[run.kind].label)} ${run.people}명에게 보내고 있습니다. 카카오톡을 건드리지 마세요.`
              : `${run.sendAt ? new Date(run.sendAt).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" }) : "곧"}에 ${withObject(RULE_INFO[run.kind].label)} ${run.people}명에게 보냅니다.${run.note ? ` (${run.note})` : ""}`}
            {failed && run.status === "planned" && <span className="block text-danger">취소하지 못했습니다. 한 번 더 눌러 주세요.</span>}
          </span>
          {run.status === "planned" && (
            <button
              type="button"
              className="btn bg-surface"
              onClick={async () => {
                setFailed(!(await cancelAutoRun(run.id)));
                setRound((value) => value + 1);
              }}
            >
              보내지 않기
            </button>
          )}
        </div>
      ))}
      {attention.map((run) => (
        <div key={run.id} role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-danger-soft px-5 py-4 text-[15px] font-medium text-danger">
          <span className="mr-auto">
            {koreanDate(run.date)} {RULE_INFO[run.kind].label}: {run.note}
          </span>
          {pathname !== "/auto" && (
            <Link href="/auto" className="btn bg-surface">
              자동발송 보기
            </Link>
          )}
          <button
            type="button"
            className="btn bg-surface"
            onClick={() => {
              const next = [...seenRuns(), keyOf(run)].slice(-50);
              localStorage.setItem(SEEN_KEY, JSON.stringify(next));
              setSeen(next);
            }}
          >
            닫기
          </button>
        </div>
      ))}
    </div>
  );
}
