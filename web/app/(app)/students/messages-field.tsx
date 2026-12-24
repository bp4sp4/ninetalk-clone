"use client";

import { useRef } from "react";
import { CARE_END, CARE_START } from "@/lib/auto/rules";
import { MAX_MESSAGE, MAX_MESSAGES, MESSAGE_BREAK } from "@/lib/message";

/** The messages everybody gets, one box each, in the order they go out. `value` holds them all (lib/message.ts). */
export function MessagesField({
  value,
  onChange,
  active,
  onActive,
  readOnly,
  tokens,
  careOnly,
}: {
  value: string;
  /** False when the change was declined. */
  onChange: (value: string) => Promise<boolean>;
  /** The box that tokens and saved texts go into. */
  active: number;
  onActive: (index: number) => void;
  readOnly: boolean;
  /** The {표시} offered under the text. */
  tokens: readonly string[];
  /** Offers the part that only 올케어반 gets. */
  careOnly: boolean;
}) {
  const parts = value.split(MESSAGE_BREAK);
  const boxes = useRef<(HTMLTextAreaElement | null)[]>([]);
  const change = (next: string[]) => onChange(next.join(MESSAGE_BREAK));
  const focus = (index: number, at?: number) =>
    requestAnimationFrame(() => {
      const box = boxes.current[index];
      box?.focus();
      if (at !== undefined) box?.setSelectionRange(at, at);
    });

  const add = async () => {
    if (!(await change([...parts, ""]))) return;
    onActive(parts.length);
    focus(parts.length);
  };
  const remove = async (index: number) => {
    if (await change(parts.filter((_, i) => i !== index))) onActive(Math.max(0, index - 1));
  };
  const move = async (index: number, to: number) => {
    const next = [...parts];
    [next[index], next[to]] = [next[to], next[index]];
    if (await change(next)) onActive(to);
  };
  const insert = async (token: string) => {
    const box = boxes.current[active];
    const text = parts[active];
    const start = box?.selectionStart ?? text.length;
    const next = text.slice(0, start) + token + text.slice(box?.selectionEnd ?? start);
    if (next.length > MAX_MESSAGE) return;
    if (await change(parts.map((part, i) => (i === active ? next : part)))) focus(active, start + token.length);
  };

  return (
    <div>
      <ol className="space-y-2.5">
        {parts.map((part, index) => (
          <li key={index} className={`rounded-2xl border p-3 transition ${parts.length > 1 && index === active ? "border-accent" : "border-border"}`}>
            <div className="mb-1.5 flex min-h-8 items-center gap-1">
              <span className="mr-auto text-sm font-bold">
                {parts.length > 1 ? `${index + 1}번째 메시지` : "보낼 메시지"}
              </span>
              {parts.length > 1 && (
                <>
                  <button type="button" className="btn min-h-8 px-2.5 py-1 text-sm" aria-label={`${index + 1}번째 메시지를 위로`} disabled={readOnly || index === 0} onClick={() => move(index, index - 1)}>
                    ▲
                  </button>
                  <button type="button" className="btn min-h-8 px-2.5 py-1 text-sm" aria-label={`${index + 1}번째 메시지를 아래로`} disabled={readOnly || index === parts.length - 1} onClick={() => move(index, index + 1)}>
                    ▼
                  </button>
                  <button type="button" className="btn min-h-8 px-2.5 py-1 text-sm" aria-label={`${index + 1}번째 메시지 삭제`} disabled={readOnly} onClick={() => remove(index)}>
                    삭제
                  </button>
                </>
              )}
            </div>
            <textarea
              ref={(box) => {
                boxes.current[index] = box;
              }}
              readOnly={readOnly}
              className={`input leading-relaxed ${parts.length > 1 ? "min-h-28" : "min-h-52"}`}
              aria-label={parts.length > 1 ? `${index + 1}번째 메시지` : "문구"}
              maxLength={MAX_MESSAGE}
              value={part}
              onFocus={() => onActive(index)}
              onChange={(event) => change(parts.map((other, i) => (i === index ? event.target.value : other)))}
            />
          </li>
        ))}
      </ol>
      <button type="button" className="btn mt-2.5 w-full border border-dashed border-accent bg-accent-soft font-bold text-accent hover:bg-accent-soft/70" disabled={readOnly || parts.length >= MAX_MESSAGES} onClick={add}>
        + 메시지 하나 더 이어 보내기
      </button>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
        <span className="text-muted">자동으로 채우기</span>
        {tokens.map((token) => (
          <button key={token} type="button" className="font-medium text-accent underline-offset-2 hover:underline" disabled={readOnly} onClick={() => insert(token)}>
            {token.slice(1, -1)}
          </button>
        ))}
        {careOnly && (
          <button type="button" className="font-medium text-accent underline-offset-2 hover:underline" disabled={readOnly} onClick={() => insert(`${CARE_START}\n\n${CARE_END}`)}>
            올케어반만 받는 부분
          </button>
        )}
      </div>
    </div>
  );
}
