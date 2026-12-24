"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Messages, reasonOf, sentLabel, SENT_STYLE } from "@/components/history-sheet";
import type { useConfirm } from "@/components/confirm-sheet";
import { useAction } from "@/components/use-action";
import { getJobPeople, resendJob, setJobMemo, type SentTo } from "@/lib/actions";
import { AUTO_TITLE, certainlyNot, getDaemonStatus, NAME_ERRORS } from "@/lib/daemon";
import type { JobSummary } from "@/lib/data";
import { markReviewed, putPick } from "@/lib/pick";
import { accountNote, needsOf, sendProblem } from "@/lib/send-check";
import { NameFix } from "./name-fix";

/** Who got what in one request, a memo about it, and sending it again. */
export function JobDetail({ job, onlyMissed, writePage, action, ask, busy }: { job: JobSummary; /** Opened to see who did not get it. */ onlyMissed: boolean; writePage: "/students" | "/compose"; action: ReturnType<typeof useAction>; ask: ReturnType<typeof useConfirm>["ask"]; /** A send is running or being asked about. */ busy: boolean }) {
  const { pending, run, setNotice } = action;
  const router = useRouter();
  const saving = useAction(); // its own: saving the memo must not turn off a button being pressed
  const [people, setPeople] = useState<SentTo[] | null>(null);
  const [everybody, setEverybody] = useState(false);
  const [memo, setMemo] = useState(job.memo);
  const [failedOnly, setFailedOnly] = useState(onlyMissed);
  /** Whose KakaoTalk name is being corrected. */
  const [fixing, setFixing] = useState<number | null>(null);

  // Again whenever the list of requests is: a send fills it, and another request may have reached these people.
  useEffect(() => {
    let gone = false;
    getJobPeople(job.id).then(
      (found) => !gone && setPeople(found),
      () => !gone && setNotice({ tone: "error", text: "받은 사람을 불러오지 못했습니다. 다시 열어 주세요." }),
    );
    return () => {
      gone = true;
    };
  }, [job, setNotice]);

  const over = job.status === "done" || job.status === "canceled";
  const missed = over ? (people?.filter((person) => certainlyNot(person) && !person.again) ?? []) : [];
  const unsure = people?.filter((person) => person.status === "failed" && !certainlyNot(person)).length ?? 0;
  const toMissed = !everybody && missed.length > 0;
  const who = toMissed ? missed : (people ?? []);
  const got = who.length - who.filter((person) => missed.includes(person)).length;
  const automatic = job.title.startsWith(AUTO_TITLE);
  const asking = useRef(false);
  /** Everything is asked before the request is made: one that was declined must not stay in the list. */
  const again = async () => {
    if (asking.current) return;
    asking.current = true;
    setNotice(null);
    try {
      const daemon = await getDaemonStatus().catch(() => null);
      const problem = sendProblem(daemon, needsOf(job));
      if (problem) return setNotice({ tone: "error", text: problem });
      const note = accountNote(daemon);
      const body = [
        got > 0 && `${got}명은 이미 받았거나 받았을 수 있습니다. 같은 문구가 한 번 더 갑니다.`,
        `${job.fileCount > 0 ? "그때 붙인 사진·파일도 함께 보냅니다. " : ""}실제로 전송되며 되돌릴 수 없습니다. 보내는 동안 PC 카카오톡은 건드리지 마세요.`,
        note && `주의: ${note}`,
      ].filter(Boolean).join("\n\n");
      if (!(await ask({ title: `${who.length}명에게 같은 문구를 다시 보낼까요?`, body, yes: "다시 보내기" }))) return;
      // The dialog may have been open for a while.
      const now = await getDaemonStatus().catch(() => null);
      const changed = sendProblem(now, needsOf(job));
      if (changed) return setNotice({ tone: "error", text: changed });
      run(
        () => resendJob(job.id, toMissed ? "missed" : "all"),
        (result) => {
          markReviewed(result.id!, daemon?.kakao_account ?? null);
          router.push(`/jobs?send=${result.id}`);
        },
      );
    } finally {
      asking.current = false;
    }
  };
  const failed = people?.filter((person) => !person.again && (person.status === "failed" || (over && person.status === "pending"))) ?? [];
  const listed = failedOnly && failed.length > 0 ? failed : (people ?? []);
  const saveMemo = () => {
    if (memo.trim() !== job.memo) saving.run(() => setJobMemo(job.id, memo));
  };
  const otherText = () => {
    putPick({ groupId: null, title: "다시 보낼 사람", friends: who.map(({ friendId, name, studentId }) => ({ id: friendId ?? 0, name, studentId: studentId ?? undefined })) });
    router.push(writePage);
  };
  return (
    <div className="mt-1 w-full rounded-2xl bg-fill p-4">
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          saveMemo();
        }}
      >
        <input className="input bg-surface" aria-label="이 발송의 메모" placeholder="메모 (예: 1차 안내, 답장 오면 상담)" maxLength={200} value={memo} onChange={(event) => setMemo(event.target.value)} onBlur={saveMemo} />
        <button type="submit" className="btn shrink-0 bg-surface" disabled={saving.pending || memo.trim() === job.memo}>
          {memo.trim() === job.memo && job.memo ? "저장됨" : "저장"}
        </button>
      </form>
      {saving.notice?.tone === "error" && <p className="mt-1.5 text-sm text-danger">메모를 저장하지 못했습니다. 다시 눌러 주세요.</p>}
      {people === null ? (
        <p className="py-6 text-center text-sm text-muted">불러오는 중…</p>
      ) : (
        <>
          {over && people.length > 0 && (
            <div className="mt-3 rounded-2xl bg-surface p-3.5">
              <p className="text-[15px] font-bold">다시 보내기</p>
              {missed.length > 0 && missed.length < people.length && (
                <div className="mt-1 flex flex-wrap gap-x-5" role="radiogroup" aria-label="다시 받을 사람">
                  {[
                    { all: false, label: `못 받은 ${missed.length}명만` },
                    { all: true, label: `받은 사람까지 ${people.length}명 모두` },
                  ].map(({ all, label }) => (
                    <label key={label} className="flex min-h-10 cursor-pointer items-center gap-2 text-[15px]">
                      <input type="radio" name={`again-${job.id}`} className="check" checked={toMissed === !all} onChange={() => setEverybody(all)} />
                      {label}
                    </label>
                  ))}
                </div>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                {!automatic && (
                  <button type="button" className="btn btn-primary" disabled={pending || busy} onClick={again}>
                    {who.length}명에게 같은 문구로 보내기
                  </button>
                )}
                <button type="button" className={`btn ${automatic ? "btn-primary" : ""}`} disabled={pending} onClick={otherText}>
                  문구 새로 쓰기
                </button>
              </div>
              <p className="mt-2 text-sm text-muted">
                {automatic
                  ? "자동발송으로 나간 카톡이라 같은 문구로는 여기서 다시 보내지 않아요(두 번 갈 수 있어요). 오늘 것은 ‘자동발송’ 화면에서 다시 보낼 수 있어요."
                  : "같은 문구로 보낼 때는 날짜나 ‘오늘’, ‘내일’ 같은 말이 지금도 맞는지 아래에서 확인해 주세요. 보내기 전에 한 번 더 물어봅니다."}
                {unsure > 0 && toMissed && ` 갔는지 알 수 없는 ${unsure}명은 두 번 갈 수 있어 뺐습니다.`}
              </p>
            </div>
          )}
          {failed.length > 0 && failed.length < people.length && (
            <div className="mt-3 flex gap-1.5" role="group" aria-label="받은 사람 목록">
              <button type="button" className="chip not-aria-pressed:bg-surface" aria-pressed={!failedOnly} onClick={() => setFailedOnly(false)}>
                전체 {people.length}명
              </button>
              <button type="button" className="chip not-aria-pressed:bg-surface" aria-pressed={failedOnly} onClick={() => setFailedOnly(true)}>
                못 받은 사람 {failed.length}명
              </button>
            </div>
          )}
          <ul className="mt-2 max-h-[60vh] overflow-y-auto">
            {listed.map((person) => (
              <li key={person.id}>
                <details className="py-1">
                  <summary className="cursor-pointer text-[15px]">
                    <span className="font-medium">{person.status === "pending" ? person.name : person.nameThen}</span>
                    {person.status !== "pending" && person.name !== person.nameThen && <span className="text-sm text-muted"> (지금 이름 {person.name})</span>}
                    {person.byName && <span className="text-sm text-muted"> (학생 이름으로 찾음)</span>} <span className={`tag ml-1 ${SENT_STYLE[person.status]}`}>{person.status === "pending" && over ? "안 보냄" : sentLabel(person)}</span>
                    {person.again && <span className="tag ml-1 bg-fill-strong text-body">이미 받음</span>}
                    {person.error && <span className="ml-1.5 text-sm text-muted">{reasonOf(person.error)}</span>}
                  </summary>
                  <Messages text={person.text} className="mt-1 mb-2 rounded-2xl bg-surface p-3.5" />
                </details>
                {person.status === "failed" && !person.again && NAME_ERRORS.has(person.error ?? "") &&
                  (fixing === person.id ? (
                    <NameFix person={person} ask={ask} busy={busy} onClose={() => setFixing(null)} />
                  ) : person.name !== person.nameThen && !person.byName ? (
                    <p className="mb-2 ml-4 text-sm text-ok">
                      {over ? "이름을 고쳤어요. 위에서 다시 보내면 이 이름으로 가요." : "이름을 고쳤어요. 이 발송이 끝난 뒤 여기서 다시 보낼 수 있어요."}{" "}
                      <button type="button" className="text-muted underline underline-offset-2" onClick={() => setFixing(person.id)}>
                        다시 고치기
                      </button>
                    </p>
                  ) : (
                    <button type="button" className="btn mb-2 ml-4 min-h-9 bg-surface px-3 text-sm" aria-label={`${person.name} 카톡 이름 고치기`} onClick={() => setFixing(person.id)}>
                      카톡 이름 고치기
                    </button>
                  ))}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
