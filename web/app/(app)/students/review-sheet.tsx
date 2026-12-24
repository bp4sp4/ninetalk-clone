"use client";

import { useEffect, useRef, useState } from "react";
import { NoticeBar } from "@/components/notice-bar";
import type { useAction } from "@/components/use-action";
import { formatBytes, isImageType } from "@/lib/attachments";
import { getDaemonStatus, type DaemonStatus } from "@/lib/daemon";
import { MAX_MESSAGE, MESSAGE_BREAK, splitMessages } from "@/lib/message";
import { accountNote, sendProblem, type Needs } from "@/lib/send-check";

const POLL_MS = 4000;

export type ReviewItem = {
  id: number;
  name: string;
  /** The friend's name in KakaoTalk; null: looked up by the student's name. */
  kakaoName: string | null;
  /** One message or several (lib/message.ts). */
  text: string;
  /** Changed for this person only. */
  edited: boolean;
  /** Worth a look; it can be sent all the same. */
  warnings: string[];
  /** Why this person gets nothing, or null. */
  stop: string | null;
  /** KakaoTalk friends this student may be. */
  candidates: string[];
};

/** Everybody with everything they are about to get, to look through, change and take people out before it goes. */
export function ReviewSheet({
  items,
  files,
  imageFirst,
  needs,
  action,
  onEdit,
  onRevert,
  onRemove,
  onLink,
  onSend,
  onClose,
}: {
  items: ReviewItem[];
  files: File[];
  imageFirst: boolean;
  needs: Needs;
  action: ReturnType<typeof useAction>;
  onEdit: (id: number, text: string) => void;
  onRevert: (id: number) => void;
  onRemove: (ids: number[]) => void;
  onLink: (id: number, kakaoName: string) => void;
  /** account: the KakaoTalk it goes out from (kakao_account in /status). */
  onSend: (account: string | null) => void;
  onClose: () => void;
}) {
  const { pending, notice, setNotice } = action;
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, []);
  /** undefined: not asked yet; null: the PC program does not answer. */
  const [daemon, setDaemon] = useState<DaemonStatus | null | undefined>(undefined);
  useEffect(() => {
    let gone = false;
    const poll = async () => {
      const status = await getDaemonStatus().catch(() => null);
      if (!gone) setDaemon(status);
    };
    poll();
    const timer = setInterval(poll, POLL_MS);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, []);
  // Said here, before a request is made: one that cannot go out would stay behind in 발송 내역.
  const blocked = daemon === undefined ? null : sendProblem(daemon, needs);
  const account = accountNote(daemon ?? null);
  const [checking, setChecking] = useState(false);
  const send = async () => {
    if (checking) return;
    setChecking(true);
    const now = await getDaemonStatus().catch(() => null);
    setDaemon(now);
    setChecking(false);
    // The account it goes out from is said above the button: if it changed just now, that is read first.
    if (sendProblem(now, needs) === null && accountNote(now) === account) onSend(now?.kakao_account ?? null);
  };
  const [onlyMarked, setOnlyMarked] = useState(false);
  const [query, setQuery] = useState("");
  /** The one message being changed. */
  const [writing, setWriting] = useState<{ id: number; index: number } | null>(null);

  const going = items.filter((item) => !item.stop);
  const stopped = items.length - going.length;
  const marked = items.filter((item) => item.stop || item.warnings.length > 0);
  const unlinked = items.filter((item) => item.kakaoName === null);
  const q = query.trim().toLowerCase();
  const shown = (onlyMarked && marked.length > 0 ? marked : items).filter((item) => !q || `${item.name} ${item.kakaoName ?? ""}`.toLowerCase().includes(q));
  const photos = files.filter((file) => isImageType(file.type)).length;
  const attached = [photos > 0 && `사진 ${photos}장`, files.length > photos && `파일 ${files.length - photos}개`].filter(Boolean).join(" · ");

  const attachments = files.length > 0 && (
    <ul className="flex max-w-[85%] flex-col items-end gap-1">
      {files.slice(0, 3).map((file, index) => (
        <li key={index} className="max-w-full truncate rounded-xl bg-surface px-3 py-1.5 text-sm">
          {isImageType(file.type) ? "사진" : "파일"} {file.name} <span className="text-muted">{formatBytes(file.size)}</span>
        </li>
      ))}
      {files.length > 3 && <li className="text-xs text-[#3b4a57]">그 밖에 {files.length - 3}개 더</li>}
    </ul>
  );

  return (
    <dialog
      ref={ref}
      className="sheet sheet-wide"
      aria-labelledby="review-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onClose();
      }}
    >
      <div className="flex h-full flex-col">
        <header>
          <h2 id="review-title" className="text-xl font-bold">
            보내기 전 검토
          </h2>
          <p className="mt-1 text-[15px] text-body">
            <strong className="text-accent">{going.length}명</strong>에게 아래 그대로 가요.
            {stopped > 0 && <strong className="text-danger"> {stopped}명은 못 보내요.</strong>}
            {attached && ` ${attached}도 함께 가요.`} 말풍선을 누르면 그 사람 것만 고칠 수 있어요.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <button type="button" className="chip" aria-pressed={!onlyMarked || marked.length === 0} onClick={() => setOnlyMarked(false)}>
              전체 {items.length}명
            </button>
            {marked.length > 0 && (
              <button type="button" className="chip" aria-pressed={onlyMarked} onClick={() => setOnlyMarked(true)}>
                확인할 사람 {marked.length}명
              </button>
            )}
            {unlinked.length > 0 && (
              <button type="button" className="chip" disabled={pending} onClick={() => onRemove(unlinked.map((item) => item.id))}>
                카톡 이름 없는 {unlinked.length}명 빼기
              </button>
            )}
            {items.length > 8 && <input className="input ml-auto w-48 py-1.5" type="search" placeholder="이름으로 찾기" aria-label="검토할 사람 찾기" value={query} onChange={(event) => setQuery(event.target.value)} />}
          </div>
        </header>
        {notice?.tone === "error" && (
          <div className="mt-3 -mb-4">
            <NoticeBar notice={notice} onClose={() => setNotice(null)} />
          </div>
        )}
        <ul className="mt-3 min-h-0 flex-1 space-y-3 overflow-y-auto rounded-2xl bg-chat p-3">
          {shown.map((item) => {
            const parts = item.text.split(MESSAGE_BREAK);
            const put = (index: number, text: string) => onEdit(item.id, parts.map((part, i) => (i === index ? text : part)).join(MESSAGE_BREAK));
            return (
              <li key={item.id} className={`rounded-2xl p-3 [content-visibility:auto] [contain-intrinsic-size:auto_9rem] ${item.stop ? "bg-surface/70" : "bg-surface/40"}`}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <strong className="text-base">{item.name}</strong>
                  <span className="min-w-0 truncate text-sm text-[#3b4a57]">{item.kakaoName ?? "카톡 이름 없음"}</span>
                  {item.edited && (
                    <button type="button" className="text-xs text-[#3b4a57] underline underline-offset-2" onClick={() => onRevert(item.id)}>
                      따로 고침 · 되돌리기
                    </button>
                  )}
                  <button type="button" className="btn ml-auto min-h-8 bg-surface px-3 py-1 text-sm" aria-label={`${item.name} 빼기`} disabled={pending} onClick={() => onRemove([item.id])}>
                    빼기
                  </button>
                </div>
                {item.stop && <p className="mt-1.5 rounded-xl bg-danger-soft px-3 py-2 text-sm font-medium text-danger">안 보내요: {item.stop}</p>}
                {item.warnings.length > 0 && (
                  <ul className="mt-1.5 space-y-0.5 rounded-xl bg-warn-soft px-3 py-2 text-sm text-warn">
                    {item.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                )}
                {item.kakaoName === null && <LinkForm key={item.candidates.join()} item={item} pending={pending} onLink={onLink} />}
                <div className="mt-2 flex flex-col items-end gap-1.5">
                  {imageFirst && attachments}
                  {parts.map((part, index) =>
                    writing?.id === item.id && writing.index === index ? (
                      <textarea
                        key={index}
                        className="min-h-32 w-full rounded-2xl bg-surface p-3.5 text-[15px] leading-relaxed outline-2 outline-accent"
                        aria-label={`${item.name}에게 보낼 ${index + 1}번째 메시지`}
                        autoFocus
                        maxLength={MAX_MESSAGE}
                        value={part}
                        onChange={(event) => put(index, event.target.value)}
                        onBlur={() => setWriting(null)}
                      />
                    ) : part.trim() ? (
                      <button
                        key={index}
                        type="button"
                        title="눌러서 이 사람 것만 고치기"
                        disabled={pending}
                        className="max-w-[85%] rounded-2xl rounded-tr-md bg-kakao px-3.5 py-2.5 text-left text-[15px] leading-relaxed break-words whitespace-pre-wrap text-kakao-ink"
                        onClick={() => setWriting({ id: item.id, index })}
                      >
                        {part.trim()}
                      </button>
                    ) : null,
                  )}
                  {!imageFirst && attachments}
                  {splitMessages(item.text).length === 0 && writing?.id !== item.id && (
                    <button type="button" className="text-sm text-[#3b4a57] underline underline-offset-2" disabled={pending} onClick={() => setWriting({ id: item.id, index: 0 })}>
                      이 사람에게만 문구 쓰기
                    </button>
                  )}
                </div>
              </li>
            );
          })}
          {shown.length === 0 && <li className="py-14 text-center text-sm text-[#3b4a57]">{items.length === 0 ? "보낼 사람이 없어요. 닫고 다시 골라 주세요." : "찾는 사람이 없어요."}</li>}
        </ul>
        <footer className="mt-4">
          {blocked && (
            <p role="alert" className="mb-2.5 rounded-2xl bg-danger-soft px-4 py-3 text-[15px] font-medium text-danger">
              지금은 보낼 수 없어요. {blocked}
              <span className="block text-sm font-normal">준비되면 이 창에서 바로 보낼 수 있어요. 쓴 내용은 그대로 있어요.</span>
            </p>
          )}
          <p className="mb-2.5 text-center text-sm text-muted">누르면 바로 보내기 시작하고 되돌릴 수 없어요. 보내는 동안 PC 카카오톡은 건드리지 마세요.{account && <strong className="block font-medium text-warn">{account}</strong>}</p>
          <div className="flex gap-2">
            <button type="button" className="btn min-h-13 rounded-2xl px-6" disabled={pending} onClick={onClose}>
              닫고 고치기
            </button>
            <button type="button" className="btn btn-primary min-h-13 flex-1 rounded-2xl text-[17px] font-bold" disabled={pending || checking || daemon === undefined || blocked !== null || going.length === 0} onClick={send}>
              {pending || checking ? "준비하고 있어요" : `${going.length}명에게 보내기`}
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  );
}

/** Which KakaoTalk friend a student is: one of those with the name, or typed in. */
function LinkForm({ item, pending, onLink }: { item: ReviewItem; pending: boolean; onLink: (id: number, kakaoName: string) => void }) {
  const [name, setName] = useState("");
  return (
    <form
      className="mt-2 flex flex-wrap items-center gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim()) onLink(item.id, name);
      }}
    >
      {item.candidates.slice(0, 4).map((candidate) => (
        <button key={candidate} type="button" className="chip bg-surface text-accent" disabled={pending} onClick={() => onLink(item.id, candidate)}>
          ‘{candidate}’ 맞아요
        </button>
      ))}
      <input className="input w-56 bg-surface py-1.5" aria-label={`${item.name}의 카톡 이름`} placeholder="카톡에 보이는 이름 넣기" list="kakao-friends" maxLength={50} value={name} onChange={(event) => setName(event.target.value)} />
      <button type="submit" className="btn bg-surface" disabled={pending || !name.trim()}>
        저장
      </button>
    </form>
  );
}
