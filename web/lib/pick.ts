"use client";

import { useEffect, useEffectEvent } from "react";

// People chosen on the 가망·그룹 page, on their way to the page that writes to them. Kept in the browser's memory only:
// a group can have thousands of names, too many for an address.
export type Pick = {
  /** The whole of this group; null: people ticked one by one. */
  groupId: number | null;
  title: string;
  /** studentId: one of the students, whatever KakaoTalk name they have or will get. */
  friends: { id: number; name: string; studentId?: number }[];
};

/** Long enough to open the next page; left unused any longer, they must not turn up in a later visit. */
const KEEP_MS = 20_000;

/** Handed over people are on the page that writes to them. */
let handed = false;
let picked: { pick: Pick; at: number } | null = null;

export const putPick = (pick: Pick) => void (picked = { pick, at: Date.now() });

/** Hands over the people once. A page may stay alive in the background: it asks each time it is shown. */
export function usePick(receive: (pick: Pick) => void | Promise<void>) {
  const received = useEffectEvent(receive);
  useEffect(() => {
    const waiting = picked;
    picked = null;
    if (!waiting || Date.now() - waiting.at >= KEEP_MS) return;
    handed = true;
    received(waiting.pick);
  }, []);
}

let sent = false;

/** A send request was made on such a page. */
export const markSent = () => {
  sent ||= handed;
  handed = false;
};
/** Clears the ticks of the page they came from when it is shown again: left there, they would get the next message too. */
export function useSent(clear: () => void) {
  const cleared = useEffectEvent(clear);
  useEffect(() => {
    if (sent) cleared();
    sent = false;
  }, []);
}

let reviewed: { jobId: number; at: number } | null = null;

/** This request was looked over person by person a moment ago: 발송 내역 sends it without asking again. Never by an address, which could be opened any time. */
export const markReviewed = (jobId: number) => void (reviewed = { jobId, at: Date.now() });
/** Whether it was; true only once. */
export function takeReviewed(jobId: number): boolean {
  const mark = reviewed;
  reviewed = null;
  return mark?.jobId === jobId && Date.now() - mark.at < KEEP_MS;
}
