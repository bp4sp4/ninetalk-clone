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
  /** What to write to them, chosen where they were. */
  text?: string;
};

/** Long enough to open the next page; left unused any longer, they must not turn up in a later visit. */
const KEEP_MS = 20_000;

/** Handed over people are on the page that writes to them. */
let handed = false;
let picked: { pick: Pick; at: number } | null = null;

/** The page that writes, while it is shown. */
let writing: { page: string; receive: (pick: Pick) => void } | null = null;

export const putPick = (pick: Pick) => void (picked = { pick, at: Date.now() });

/** For people who come from outside, when that page may be the one shown already. Returns whether it has them now; else it has to be opened. */
export function handPick(pick: Pick, page: string): boolean {
  if (writing?.page !== page) {
    putPick(pick);
    return false;
  }
  handed = true;
  writing.receive(pick);
  return true;
}

/** Hands over the people once. A page may stay alive in the background: it asks each time it is shown. */
export function usePick(page: string, receive: (pick: Pick) => void | Promise<void>) {
  const received = useEffectEvent(receive);
  useEffect(() => {
    const own = { page, receive: (pick: Pick) => void received(pick) };
    writing = own;
    const waiting = picked;
    picked = null;
    if (waiting && Date.now() - waiting.at < KEEP_MS) {
      handed = true;
      received(waiting.pick);
    }
    return () => {
      if (writing === own) writing = null;
    };
  }, [page]);
}

let looked: { name: string; at: number } | null = null;
/** Who the 오피스 page should show when it opens: somebody who is not tied to a KakaoTalk friend yet. */
export const putLook = (name: string) => void (looked = { name, at: Date.now() });
export function useLook(show: (name: string) => void) {
  const shown = useEffectEvent(show);
  useEffect(() => {
    const waiting = looked;
    looked = null;
    if (waiting && Date.now() - waiting.at < KEEP_MS) shown(waiting.name);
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

let reviewed: { jobId: number; account: string | null; at: number } | null = null;

/**
 * "Send" was answered for this request a moment ago: 발송 내역 sends it without asking again. Never by an address, which
 * could be opened any time. account: the KakaoTalk it was said to go out from (kakao_account in /status).
 */
export const markReviewed = (jobId: number, account: string | null) => void (reviewed = { jobId, account, at: Date.now() });
/** The answer for this request, only once; null: it has to be asked. */
export function takeReviewed(jobId: number): { account: string | null } | null {
  const mark = reviewed;
  reviewed = null;
  return mark?.jobId === jobId && Date.now() - mark.at < KEEP_MS ? mark : null;
}

let fromMenu: string | null = null;
const shownPages = new Map<string, () => void>();

/** A page was chosen in the menu, also the one that is shown already. */
export function openFromMenu(href: string) {
  const again = shownPages.get(href);
  if (again) again();
  else fromMenu = href;
}
/** Runs when the page is opened from the menu: there it starts from the whole list, whoever it was showing before. */
export function useMenuOpen(href: string, begin: () => void) {
  const begun = useEffectEvent(begin);
  useEffect(() => {
    if (fromMenu === href) begun();
    fromMenu = null;
    shownPages.set(href, () => begun());
    return () => void shownPages.delete(href);
  }, [href]);
}
