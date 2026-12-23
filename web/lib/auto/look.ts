import "server-only";
// Looks one friend up in KakaoTalk by a part of the name, for "이름으로 찾기" (friends/find-friend.tsx). Here and not in
// the browser: the server knows of a send about to start, and the other pages can tell this from a reading they started.
import { DAEMON_STATE_LABELS, DaemonError, findFriends, getDaemonStatus, getSyncedFriends, KAKAO_BLOCKING_STATES, startFriendSync, stopFriendSync } from "../daemon";
import { foundNames, type Looked } from "../look";
import { isLooking, isPaused, isReading, setLooking } from "./control";
import { findNow, registered } from "./find";
import { sendComing } from "./friends";

const POLL_MS = 500;
const LOST_POLLS = 30;

/** Shared by the pages and the route handlers, which do not have the same copy of this file. */
const look = ((globalThis as unknown as { ninetalkLook?: { stop: boolean } }).ninetalkLook ??= { stop: false });

export const stopLook = () => void (look.stop = true);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const nobody = (problem: string): Looked => ({ hits: [], unreadable: 0, problem });

export async function lookUp(userId: number, query: string): Promise<Looked> {
  if (isLooking()) return nobody("이미 찾고 있어요. 끝난 뒤 다시 눌러 주세요.");
  if (isReading() || findNow().on) return nobody("지금 새 카톡 친구를 확인하고 있어요. 끝난 뒤 다시 눌러 주세요.");
  if (isPaused()) return nobody("지금은 찾을 수 없어요. 잠시 뒤 다시 눌러 주세요.");
  if (sendComing()) return nobody("곧 보낼 카톡이 있어요. 다 보낸 뒤 다시 눌러 주세요.");
  look.stop = false;
  setLooking(true);
  try {
    return await search(query, registered(userId));
  } finally {
    setLooking(false);
  }
}

async function search(query: string, known: string[]): Promise<Looked> {
  const status = await getDaemonStatus().catch(() => null);
  if (!status) return nobody("PC 프로그램에 연결되지 않았어요. 한평생톡을 껐다가 다시 켜 주세요.");
  if (status.kakao_account === "sandboxed") return nobody("이 PC의 카카오톡에서는 친구를 찾을 수 없어요.");
  if (status.status !== "Ready") {
    const state = DAEMON_STATE_LABELS[status.status] ?? "작업 중";
    return nobody(KAKAO_BLOCKING_STATES.has(status.status) ? `카카오톡이 준비되지 않았어요: ${state}` : `PC 프로그램이 다른 일을 하고 있어요: ${state}. 끝난 뒤 다시 눌러 주세요.`);
  }
  let whole = false;
  try {
    try {
      // "홍길동 1234" is also looked for as "홍길동1234".
      await findFriends([[...new Set([query, query.replace(/\s+/g, "")])]], known);
    } catch (error) {
      // The Mac program cannot look people up, but reads the whole list in seconds.
      if (!(error instanceof DaemonError) || error.status !== 400) throw error;
      whole = true;
      await startFriendSync("Start-all", undefined, known);
    }
  } catch (error) {
    // Without an answer it may have started all the same.
    if (!(error instanceof DaemonError && error.refused)) await stopFriendSync().catch(() => {});
    return nobody(error instanceof DaemonError ? error.message : "PC 프로그램이 답하지 않았어요. 잠시 뒤 다시 눌러 주세요.");
  }
  let why = "";
  let silent = 0;
  for (;;) {
    await sleep(POLL_MS);
    if (!why && !look.stop && isPaused()) why = "찾기를 멈췄어요. 잠시 뒤 다시 눌러 주세요.";
    if (!why && !look.stop && sendComing()) why = "곧 보낼 카톡이 있어 찾기를 멈췄어요. 다 보낸 뒤 다시 눌러 주세요.";
    // Asked again until it stops: a send has to wait for it.
    if (why || look.stop) await stopFriendSync().catch(() => {});
    const now = await getDaemonStatus().catch(() => null);
    if (!now) {
      if (++silent >= LOST_POLLS) return nobody("PC 프로그램이 답하지 않아 찾기를 그만뒀어요.");
      continue;
    }
    silent = 0;
    if (now.status === "GetKaoFriends") continue;
    if (!why && !look.stop && now.last_error) why = `카톡에서 찾지 못했어요: ${now.last_error}`;
    break;
  }
  const list = await getSyncedFriends().catch(() => null);
  if (!list) return nobody(why || "찾은 결과를 받지 못했어요. 다시 눌러 주세요.");
  return { ...foundNames(list, query, whole), problem: why };
}
