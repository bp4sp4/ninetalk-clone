"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Messages, reasonOf, sentLabel, SENT_STYLE } from "@/components/history-sheet";
import type { useConfirm } from "@/components/confirm-sheet";
import { useAction } from "@/components/use-action";
import { getJobPeople, resendJob, setJobMemo, type SentTo } from "@/lib/actions";
import { AUTO_TITLE, certainlyNot } from "@/lib/daemon";
import type { JobSummary } from "@/lib/data";
import { putPick } from "@/lib/pick";

/** Who got what in one request, a memo about it, and sending it again. */
export function JobDetail({ job, writePage, action, ask, busy }: { job: JobSummary; writePage: "/students" | "/compose"; action: ReturnType<typeof useAction>; ask: ReturnType<typeof useConfirm>["ask"]; /** A send is running or being asked about. */ busy: boolean }) {
  const { pending, run, setNotice } = action;
  const router = useRouter();
  const saving = useAction(); // its own: saving the memo must not turn off a button being pressed
  const [people, setPeople] = useState<SentTo[] | null>(null);
  const [everybody, setEverybody] = useState(false);
  const [memo, setMemo] = useState(job.memo);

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
  const again = async () => {
    if (got > 0 && !(await ask({ title: "같은 문구를 한 번 더 보낼까요?", body: `${got}명은 이미 받았거나 받았을 수 있습니다. 같은 문구가 한 번 더 갑니다.`, yes: "한 번 더 보내기" }))) return;
    run(() => resendJob(job.id, toMissed ? "missed" : "all"), (result) => router.push(`/jobs?send=${result.id}`));
  };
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
              <div className="flex flex-wrap items-center gap-2">
                <span className="mr-auto text-[15px] font-bold">다시 보내기</span>
                {missed.length > 0 && missed.length < people.length && (
                  <span className="flex gap-1.5" role="group" aria-label="다시 받을 사람">
                    <button type="button" className="chip" aria-pressed={toMissed} onClick={() => setEverybody(false)}>
                      못 받은 {missed.length}명만
                    </button>
                    <button type="button" className="chip" aria-pressed={!toMissed} onClick={() => setEverybody(true)}>
                      전체 {people.length}명
                    </button>
                  </span>
                )}
                <button type="button" className="btn" disabled={pending || busy || automatic} onClick={again}>
                  같은 문구로
                </button>
                <button type="button" className="btn btn-primary" disabled={pending} onClick={otherText}>
                  다른 문구로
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
          <ul className="mt-3 max-h-80 overflow-y-auto">
            {people.map((person) => (
              <li key={person.id}>
                <details className="py-1">
                  <summary className="cursor-pointer text-[15px]">
                    <span className="font-medium">{person.status === "pending" ? person.name : person.nameThen}</span>
                    {person.status !== "pending" && person.name !== person.nameThen && <span className="text-sm text-muted"> (지금 이름 {person.name})</span>}
                    {person.byName && <span className="text-sm text-muted"> (학생 이름으로 찾음)</span>} <span className={`tag ml-1 ${SENT_STYLE[person.status]}`}>{person.status === "pending" && over ? "안 보냄" : sentLabel(person)}</span>
                    {person.again && <span className="tag ml-1 bg-fill-strong text-body">다른 발송으로 받음</span>}
                    {person.error && <span className="ml-1.5 text-sm text-muted">{reasonOf(person.error)}</span>}
                  </summary>
                  <Messages text={person.text} className="mt-1 mb-2 rounded-2xl bg-surface p-3.5" />
                </details>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
