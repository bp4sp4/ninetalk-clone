"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useConfirm } from "@/components/confirm-sheet";
import { NoticeBar } from "@/components/notice-bar";
import { useAction } from "@/components/use-action";
import { formatTime } from "@/components/history-sheet";
import { cancelJob, closeJob, findJobs, getSendPayload, recordSendResults } from "@/lib/actions";
import type { JobSummary } from "@/lib/data";
import {
  DAEMON_STATE_LABELS,
  DaemonError,
  KAKAO_BLOCKING_STATES,
  SEND_ERROR_LABELS,
  getDaemonStatus,
  getSendResult,
  startSend,
  stopSend,
  type DaemonStatus,
  type SendRunState,
} from "@/lib/daemon";
import { takeReviewed } from "@/lib/pick";
import { JobDetail } from "./job-detail";

const STATUS: Record<JobSummary["status"], { label: string; className: string }> = {
  queued: { label: "대기 중", className: "bg-warn-soft text-warn" },
  sending: { label: "발송 중", className: "bg-accent-soft text-accent" },
  done: { label: "완료", className: "bg-ok-soft text-ok" },
  canceled: { label: "취소됨", className: "bg-fill text-muted" },
};

const POLL_MS = 1500;
const RUN_END: Record<Exclude<SendRunState, "running">, string> = {
  done: "발송을 마쳤습니다.",
  stopped: "발송을 중단했습니다. 아직 받지 않은 사람은 대기 중으로 남아 있어, ‘보내기’를 누르면 이어서 보냅니다.",
  failed: "PC 프로그램이 발송을 멈췄습니다(카카오톡 상태를 확인하세요). 남은 사람은 대기 중으로 돌아갑니다.",
};

type ActiveRun = { jobId: number; handled: number; total: number; /** 중단 was pressed; the PC program finishes the message it is on. */ stopping?: boolean };

type Support = { images: boolean; files: boolean; multi: boolean };
const supportOf = (status: DaemonStatus): Support => ({ images: status.images === true, files: status.files === true, multi: status.multi === true });

/** "사진 2장", "파일 1개", "사진 1장·파일 1개". */
function attachmentLabel(job: JobSummary) {
  const photos = job.fileCount - job.documentCount;
  return [photos > 0 && `사진 ${photos}장`, job.documentCount > 0 && `파일 ${job.documentCount}개`].filter(Boolean).join("·");
}

/** Which KakaoTalk a send goes out from, when that is not obvious; "" otherwise. */
function accountNote(status: DaemonStatus | null) {
  if (status?.kakao_account === "sandboxed") return "\n\n주의: 샌드박스 안에 켜진 카카오톡 계정으로 나갑니다.";
  if (status?.kakao_account === "plain_of_several")
    return "\n\n주의: 카카오톡이 여러 개 켜져 있습니다. 샌드박스 밖의 기본 카카오톡 계정으로 나갑니다.";
  return "";
}

/** Why this PC program cannot send the job, or null. */
function unsupportedReason(job: JobSummary, support: Support) {
  if (job.multi && !support.multi) return "이 PC 프로그램은 메시지 여러 개, 사진·파일 6개 이상, 카톡 이름 없는 학생에게는 보낼 수 없습니다. 앱을 새 버전으로 업데이트해 주세요.";
  if (job.documentCount > 0 && !support.files) return "이 PC 프로그램은 파일을 보낼 수 없습니다. PC 프로그램(한평생톡)을 최신 버전으로 업데이트해 주세요.";
  if (job.fileCount > job.documentCount && !support.images) return "이 PC 프로그램은 사진을 보낼 수 없습니다. 앱을 새 버전으로 업데이트해 주세요.";
  return null;
}

export function JobsList({ jobs, writePage }: { jobs: JobSummary[]; /** Where a new text to the same people is written. */ writePage: "/students" | "/compose" }) {
  const action = useAction();
  const { pending, notice, setNotice, run } = action;
  const { ask, sheet } = useConfirm();
  const router = useRouter();
  const [active, setActive] = useState<ActiveRun | null>(null);
  const [starting, setStarting] = useState(false);
  const [opened, setOpened] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  /** The answer to the search, also about requests older than the ones listed. */
  const [found, setFound] = useState<{ query: string; jobs: JobSummary[] } | null>(null);
  const wanted = query.trim();
  useEffect(() => {
    if (!wanted) return;
    let gone = false;
    const timer = setTimeout(
      () =>
        findJobs(wanted).then(
          (answer) => !gone && setFound({ query: wanted, jobs: answer }),
          () => !gone && setNotice({ tone: "error", text: "찾지 못했습니다. 잠시 후 다시 해 주세요." }),
        ),
      300,
    );
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [wanted, jobs, setNotice]); // jobs: again when something was sent or changed
  const listed = wanted ? (found?.query === wanted ? found.jobs : null) : jobs;
  // What the PC program can send besides text (images: Mac and Windows; files: Windows). null = unknown.
  const [support, setSupport] = useState<Support | null>(null);
  useEffect(() => {
    getDaemonStatus()
      .then((status) => setSupport(supportOf(status)))
      .catch(() => setSupport(null));
  }, []);
  // Results already written to the server for the active run (the daemon returns the whole list each time).
  const recorded = useRef(0);
  const polling = useRef(false);

  const follow = useCallback((jobId: number, total: number, alreadyRecorded = 0) => {
    recorded.current = alreadyRecorded;
    setActive({ jobId, handled: alreadyRecorded, total });
  }, []);

  // While a run is active, copy the PC program's results to the server until it stops.
  useEffect(() => {
    if (!active) return;
    let failures = 0;
    const timer = setInterval(async () => {
      if (polling.current) return;
      polling.current = true;
      try {
        const result = await getSendResult();
        failures = 0;
        if (result.job_id !== active.jobId) {
          // It was started again meanwhile and knows nothing of this run, or it is at another one (an automatic send).
          clearInterval(timer);
          setActive(null);
          router.refresh();
          setNotice({ tone: "error", text: "이 발송의 결과를 더 받을 수 없습니다(PC 프로그램이 다시 켜졌을 수 있습니다). ‘발송 중’으로 남아 있으면 카카오톡에서 마지막 사람을 확인한 뒤 ‘결과 정리하기’를 눌러 주세요." });
          return;
        }
        const finished = result.state !== "running";
        const fresh = result.results.slice(recorded.current);
        if (fresh.length > 0 || finished) {
          await recordSendResults(active.jobId, fresh, finished);
          recorded.current = result.results.length;
        }
        if (finished) {
          clearInterval(timer);
          setActive(null);
          setNotice({ tone: result.state === "failed" ? "error" : "ok", text: RUN_END[result.state as Exclude<SendRunState, "running">] });
        } else {
          setActive((current) => current && { ...current, handled: result.results.length });
        }
      } catch {
        if (++failures >= 5) {
          clearInterval(timer);
          setActive(null);
          setNotice({ tone: "error", text: "PC 프로그램과 연결이 끊어졌습니다. 이 화면을 다시 열면 결과를 이어서 받습니다." });
        }
      } finally {
        polling.current = false;
      }
    }, POLL_MS);
    return () => clearInterval(timer);
    // Restart only for a different run; progress updates must not reset the timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.jobId]);

  // A job left "sending" (tab closed or reloaded mid-run): pick up the PC program's results.
  // Not while start() runs: the job is already "sending" then, but the PC program still holds the previous
  // run of the same job, which would look finished and put the job back to "queued" mid-send.
  const sendingJob = jobs.find((job) => job.status === "sending");
  useEffect(() => {
    if (!sendingJob || active || starting) return;
    let canceled = false;
    getSendResult()
      .then(async (result) => {
        if (canceled || result.job_id !== sendingJob.id) return;
        if (result.state === "running") follow(sendingJob.id, sendingJob.total);
        else await recordSendResults(sendingJob.id, result.results, true);
      })
      .catch(() => {
        /* PC program offline: the row offers "결과 정리하기" */
      });
    return () => {
      canceled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendingJob?.id, starting]);

  // Set from the first click until the send has started: a second click while the PC program is being asked
  // would open a second confirm dialog for the same people.
  const asking = useRef(false);
  const start = async (job: JobSummary) => {
    if (asking.current) return;
    asking.current = true;
    setStarting(true);
    try {
      await confirmAndSend(job);
    } finally {
      asking.current = false;
      setStarting(false);
    }
  };

  const confirmAndSend = async (job: JobSummary) => {
    const remaining = job.total - job.sent - job.failed;
    // Asked before the confirm dialog: it says which account the messages go out from, and a request the PC
    // program would refuse should not ask "send?" first.
    const daemon = await getDaemonStatus().catch(() => null);
    // null: the PC program did not answer — that says nothing about attachments, so the button stays usable.
    if (daemon === null || job.fileCount > 0 || job.multi) setSupport(daemon && supportOf(daemon));
    if (daemon === null) {
      setNotice({ tone: "error", text: "PC 프로그램이 켜져 있지 않습니다. PC 프로그램을 실행한 뒤 다시 눌러 주세요." });
      return;
    }
    if (notReady(daemon.status)) return;
    const refusal = unsupportedReason(job, supportOf(daemon));
    if (refusal) {
      setNotice({ tone: "error", text: refusal });
      return;
    }
    // Looked over person by person just now. Which account it goes out from is not said there: then it is asked here.
    const reviewed = takeReviewed(job.id) && accountNote(daemon) === "";
    if (
      !reviewed &&
      !(await ask({
        title: `${remaining}명에게 카톡을 보낼까요?`,
        body:
          `${job.fileCount > 0 ? `${attachmentLabel(job)}도 함께 보냅니다. ` : ""}실제로 전송되며 되돌릴 수 없습니다.\n` +
          "보내는 동안 이 화면을 열어 두고, PC 카카오톡은 건드리지 마세요." +
          accountNote(daemon),
        yes: "보내기",
      }))
    )
      return;
    setNotice(null);
    // Asked again: the dialog may have been open for a while.
    const now = await getDaemonStatus().catch(() => null);
    if (now === null) {
      setNotice({ tone: "error", text: "PC 프로그램이 켜져 있지 않습니다. PC 프로그램을 실행한 뒤 다시 눌러 주세요." });
      return;
    }
    if (notReady(now.status)) return;
    if ((now.kakao_account ?? null) !== (daemon.kakao_account ?? null)) {
      setNotice({ tone: "error", text: "그사이 켜져 있는 카카오톡이 바뀌어 보내지 않았습니다. 다시 눌러 어느 계정으로 나가는지 확인해 주세요." });
      return;
    }

    const loaded = await getSendPayload(job.id);
    if (!loaded.ok) {
      setNotice({ tone: "error", text: loaded.error });
      return;
    }
    try {
      await startSend(loaded.payload);
    } catch (error) {
      if (error instanceof DaemonError && error.refused) {
        // getSendPayload marked the job as sending; put it back in the queue.
        await recordSendResults(job.id, [], true);
        setNotice({ tone: "error", text: `PC 프로그램이 발송을 시작하지 못했습니다. ${error.message}` });
        return;
      }
      // No clear answer: it may have started anyway. Back in the queue, the same people could get it twice.
      const result = await getSendResult().catch(() => null);
      if (result?.job_id !== job.id) {
        setNotice({ tone: "error", text: "PC 프로그램이 답하지 않아 보냈는지 알 수 없습니다. 채팅방을 확인한 뒤 ‘결과 정리하기’를 눌러 주세요." });
        return;
      }
    }
    follow(job.id, loaded.payload.recipients.length);
  };

  const stop = async () => {
    setActive((current) => current && { ...current, stopping: true });
    try {
      await stopSend();
    } catch {
      setActive((current) => current && { ...current, stopping: false });
      setNotice({ tone: "error", text: "PC 프로그램이 답하지 않아 중단하지 못했습니다. 다시 눌러 주세요." });
    }
  };

  /** Says why when the PC program cannot start a send now. */
  const notReady = (status: string) => {
    if (status === "Ready") return false;
    setNotice({
      tone: "error",
      text: KAKAO_BLOCKING_STATES.has(status)
        ? `카카오톡이 준비되지 않았습니다: ${DAEMON_STATE_LABELS[status] ?? status}`
        : `PC 프로그램이 다른 작업 중입니다: ${DAEMON_STATE_LABELS[status] ?? status}`,
    });
    return true;
  };

  // Arriving from the composer (/jobs?send=<id>): offer to send the request just made. start() still asks.
  const sendParam = Number(useSearchParams().get("send"));
  // The number, not just "done": this page stays alive in the background and is shown again for the next request.
  const offered = useRef(0);
  useEffect(() => {
    if (!sendParam || offered.current === sendParam || active) return;
    const job = jobs.find((item) => item.id === sendParam && item.status === "queued");
    if (!job) return;
    offered.current = sendParam;
    router.replace("/jobs", { scroll: false });
    // After the page has painted, so the list is visible behind the confirm dialog.
    setTimeout(() => start(job), 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendParam, jobs]);

  if (jobs.length === 0) {
    return (
      <div className="card p-14 text-center text-[15px] text-muted">
        아직 발송 요청이 없습니다.{" "}
        <Link href="/students" className="text-accent underline">
          학생 카톡
        </Link>
        에서 첫 요청을 만들어 보세요.
      </div>
    );
  }

  return (
    <div>
      {sheet}
      <NoticeBar notice={notice} onClose={() => setNotice(null)} />
      {active && (
        <div className="card mb-4 flex flex-wrap items-center gap-3 p-5" role="status">
          <div className="min-w-0 flex-1">
            <p className="font-medium">
              {active.stopping ? "중단하는 중" : "PC 카카오톡으로 보내는 중"} · {active.handled} / {active.total}명 처리
            </p>
            <p className="text-xs text-muted">
              {active.stopping ? "지금 보내던 것만 마치고 멈춥니다." : "이 화면을 닫지 마세요. 사람이 보내는 속도보다 느리게 한 명씩 보냅니다."}
            </p>
            <div className="mt-2 h-1.5 w-full max-w-sm overflow-hidden rounded-full bg-fill-strong">
              <div className="h-full bg-accent" style={{ width: `${active.total ? (active.handled / active.total) * 100 : 0}%` }} />
            </div>
          </div>
          <button type="button" className="btn" disabled={active.stopping} onClick={stop}>
            {active.stopping ? "중단하는 중…" : "중단"}
          </button>
        </div>
      )}
      <input className="input mb-3 bg-surface" type="search" placeholder="받은 사람, 문구, 메모로 찾기" aria-label="발송 내역 찾기" value={query} onChange={(event) => setQuery(event.target.value)} />
      <ul className="card p-2">
        {(listed === null || listed.length === 0) && <li className="py-14 text-center text-[15px] text-muted">{listed === null ? "찾는 중…" : "찾는 발송 내역이 없어요."}</li>}
        {listed?.map((job) => {
          const status = STATUS[job.status];
          const progress = job.total ? Math.round(((job.sent + job.failed) / job.total) * 100) : 0;
          const isActive = active?.jobId === job.id;
          return (
            <li key={job.id} className="flex flex-wrap items-center gap-3 p-4">
              <span className={`tag ${status.className}`}>{status.label}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-base font-bold">{job.title}</p>
                <p className="mt-0.5 text-sm text-muted">
                  {formatTime(job.createdAt)} · {job.total}명{job.fileCount > 0 && ` · ${attachmentLabel(job)}`}
                  {(job.sent > 0 || job.failed > 0) && ` · 성공 ${job.sent} / 실패 ${job.failed}`}
                </p>
                {job.memo && opened !== job.id && <p className="mt-0.5 truncate text-sm text-body">메모: {job.memo}</p>}
                {job.status === "sending" && (
                  <div className="mt-2 h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-fill-strong">
                    <div className="h-full bg-accent" style={{ width: `${progress}%` }} />
                  </div>
                )}
                {job.failures.length > 0 && opened !== job.id && (
                  <details className="mt-1 text-sm text-muted">
                    <summary className="cursor-pointer">실패 {job.failed}명 보기</summary>
                    <ul className="mt-1 space-y-0.5">
                      {job.failures.map((failure, index) => (
                        <li key={index}>
                          {failure.name} — {SEND_ERROR_LABELS[failure.error ?? ""] ?? failure.error ?? "알 수 없음"}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {job.status === "queued" && support && unsupportedReason(job, support) && (
                  <p className="mt-1 text-sm text-muted">{unsupportedReason(job, support)}</p>
                )}
              </div>
              {job.status === "queued" && (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={starting || pending || active !== null || (support !== null && unsupportedReason(job, support) !== null)}
                    onClick={() => start(job)}
                  >
                    보내기
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={pending || starting}
                    onClick={async () => {
                      if (await ask({ title: "이 발송을 취소할까요?", yes: "취소하기" })) run(() => cancelJob(job.id));
                    }}
                  >
                    취소
                  </button>
                </>
              )}
              {job.status === "sending" && !isActive && (
                <button
                  type="button"
                  className="btn"
                  disabled={pending}
                  onClick={async () => {
                    if (await ask({ title: "이 발송의 결과를 정리할까요?", body: "PC 프로그램에 남은 결과를 기록합니다. 결과가 없는 사람은 ‘보냈는지 알 수 없음’이 되고, 두 번 가지 않게 다시 보내지 않습니다.", yes: "정리하기" }))
                      run(() => closeJob(job.id));
                  }}
                >
                  결과 정리하기
                </button>
              )}
              <button type="button" className="btn" aria-expanded={opened === job.id} onClick={() => setOpened(opened === job.id ? null : job.id)}>
                {opened === job.id ? "닫기" : job.status === "done" || job.status === "canceled" ? "자세히 · 다시 보내기" : "자세히"}
              </button>
              {opened === job.id && <JobDetail job={job} writePage={writePage} action={action} ask={ask} busy={starting || active !== null} />}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
