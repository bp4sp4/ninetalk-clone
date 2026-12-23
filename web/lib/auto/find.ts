import "server-only";
// Looks people of the office's list up in KakaoTalk's own friend search ("홍길동5678") and registers the friends found.
// Reading the whole friend list takes minutes on Windows with thousands of friends; this takes a second or two a person.
import { DAEMON_STATE_LABELS, DaemonError, findFriends, getDaemonStatus, getSyncedFriends, KAKAO_BLOCKING_STATES, startFriendSync, stopFriendSync, type KakaoFriendList } from "../daemon";
import { db, transaction } from "../db";
import { registerFriends } from "../friends-store";
import { goneNames } from "../office-leads";
import { isSame, searchTexts, type FindResult, type Lead, type LeadMatch } from "../leads";
import { isLooking, isPaused, isReading } from "./control";
import { getFriendWatch, groupOf, sendComing } from "./friends";

const POLL_MS = 500;
const LOST_POLLS = 30;
/** With one press. The number is in the text of the button's card (office/find-friends.tsx), too. */
export const FIND_MOST = 20;

type Find = { on: boolean; done: number; total: number; stop: boolean; note: string; ok: boolean; result: FindResult | null };
const find = ((globalThis as unknown as { ninetalkFind?: Find }).ninetalkFind ??= { on: false, done: 0, total: 0, stop: false, note: "", ok: true, result: null });

export const findNow = () => ({ on: find.on, done: find.done, total: find.total, note: find.note, ok: find.ok });
/** Who the last search found, until its note is closed. */
export const findResult = () => find.result;
export const stopFind = () => void (find.stop = true);
export const clearFind = () => void (find.on || Object.assign(find, { note: "", result: null }));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The latest people who may be friends that are not registered here yet. */
export function toFind(leads: readonly Lead[], matches: readonly LeadMatch[]): Lead[] {
  return leads.filter((lead, index) => matches[index].state !== "linked" && lead.last4 && /^[\p{L}\s]{2,}$/u.test(lead.name)).slice(0, FIND_MOST);
}

/** all: everybody of the office's list. Returns why it cannot start, or null: then findNow() tells how it goes. */
export async function startFind(userId: number, leads: readonly Lead[], all: readonly Lead[]): Promise<string | null> {
  if (find.on) return "이미 찾고 있습니다.";
  if (leads.length === 0) return "카톡에서 찾아볼 사람이 없습니다.";
  if (isReading()) return "지금 새 카톡 친구를 확인하고 있습니다. 끝난 뒤 다시 눌러 주세요.";
  if (isLooking()) return "‘이름으로 찾기’로 친구를 찾고 있습니다. 끝난 뒤 다시 눌러 주세요.";
  if (isPaused()) return "지금은 찾을 수 없습니다. 잠시 뒤 다시 눌러 주세요.";
  if (sendComing()) return "곧 보낼 카톡이 있습니다. 다 보낸 뒤 다시 눌러 주세요.";
  Object.assign(find, { on: true, done: 0, total: leads.length, stop: false, note: "", ok: true, result: null });
  let started = false;
  let searched = true;
  try {
    const status = await getDaemonStatus().catch(() => null);
    if (!status) return "PC 프로그램에 연결되지 않았습니다.";
    if (status.kakao_account === "sandboxed") return "이 PC의 카카오톡에서는 친구를 찾을 수 없습니다.";
    if (status.status !== "Ready") {
      const state = DAEMON_STATE_LABELS[status.status] ?? "작업 중";
      return KAKAO_BLOCKING_STATES.has(status.status) ? `카카오톡이 준비되지 않았습니다: ${state}` : `PC 프로그램이 다른 일을 하고 있습니다: ${state}. 끝난 뒤 다시 눌러 주세요.`;
    }
    const names = registered(userId);
    const textsOf = searchTexts(all, names);
    // Of many people only the usual way of writing: nobody found takes the longest.
    const texts = leads.map((lead) => (leads.length === 1 ? textsOf(lead) : textsOf(lead).slice(0, 1)));
    try {
      await findFriends(texts, names);
    } catch (error) {
      // The Mac program cannot look people up, but reads the whole list in seconds.
      if (!(error instanceof DaemonError) || error.status !== 400) throw error;
      searched = false;
      find.total = 0; // it counts other things
      await startFriendSync("Start-all", undefined, names);
    }
    started = true;
  } catch (error) {
    if (!(error instanceof DaemonError && error.refused)) await stopFriendSync().catch(() => {});
    return error instanceof DaemonError ? error.message : "PC 프로그램이 답하지 않았습니다. 잠시 뒤 다시 눌러 주세요.";
  } finally {
    if (!started) find.on = false;
  }
  void finish(userId, leads, searched)
    .catch((error) => {
      console.error("find: failed", error instanceof Error ? error.message : "unknown");
      Object.assign(find, { ok: false, note: "찾은 친구를 추가하지 못했습니다. 다시 눌러 주세요." });
    })
    .finally(() => void (find.on = false));
  return null;
}

/** The latest first: the PC program tries the search with the first ones, and old ones may be gone from KakaoTalk. */
export const registered = (userId: number) => (db.prepare("SELECT name FROM friends WHERE user_id = ? ORDER BY id DESC").all(userId) as { name: string }[]).map((row) => row.name);

async function finish(userId: number, leads: readonly Lead[], searched: boolean) {
  const say = (ok: boolean, note: string) => void Object.assign(find, { ok, note });
  let silent = 0;
  let why = "";
  for (;;) {
    await sleep(POLL_MS);
    if (!why && (find.stop || isPaused() || sendComing())) why = find.stop ? "찾기를 멈췄습니다." : "곧 보낼 카톡이 있어 찾기를 멈췄습니다. 다 보낸 뒤 다시 눌러 주세요.";
    // Asked again until it stops: a send has to wait for it.
    if (why) await stopFriendSync().catch(() => {});
    const status = await getDaemonStatus().catch(() => null);
    if (!status) {
      if (++silent >= LOST_POLLS) return say(false, "PC 프로그램이 답하지 않아 찾기를 그만뒀습니다.");
      continue;
    }
    silent = 0;
    if (status.status === "GetKaoFriends") {
      find.done = Math.min(find.total, Math.max(find.done, status.current_check_cnt ?? 0));
      continue;
    }
    if (!why && status.last_error) return say(false, `카톡에서 찾지 못했습니다: ${status.last_error}`);
    break;
  }
  const before = registered(userId);
  // Friends removed here from their person come back only when that person is looked for.
  const { fresh, unreadable, doubtful } = pickFound(await getSyncedFriends(), leads, [...before, ...(leads.length > 1 ? goneNames() : [])], searched);
  transaction(() => registerFriends(userId, fresh, "Honorific", groupOf(userId, getFriendWatch())));
  const found = fresh.map((kakaoName) => ({ kakaoName, lead: leads.find((lead) => isSame(lead, kakaoName))! }));
  const seen = [...fresh, ...doubtful];
  const rowOf = (lead: Lead) => ({ rowId: lead.rows[0].id, name: lead.name });
  const others = leads.filter((lead) => !seen.some((name) => isSame(lead, name)));
  const there = others.filter((lead) => before.some((name) => isSame(lead, name)));
  // Stopped half way: nobody can say who is not there.
  find.result = { found: found.map(({ lead, kakaoName }) => ({ ...rowOf(lead), kakaoName })), there: there.map(rowOf), missed: why ? [] : others.filter((lead) => !there.includes(lead)).map(rowOf), doubtful, unreadable };
  if (why) return say(true, why + (fresh.length > 0 ? ` 그때까지 찾은 ${fresh.length}명은 추가했습니다.` : ""));
  if (fresh.length > 0) return say(true, `카톡 친구 ${fresh.length}명을 찾아 추가했습니다.`);
  if (doubtful.length + unreadable > 0) return say(true, "찾은 친구가 있지만 추가하지 못했습니다.");
  if (leads.length === 1 && there.length === 1) return say(true, `${leads[0].name}님은 이미 카톡 친구 목록에 있습니다. 어느 친구인지 골라 연결해 주세요.`);
  say(true, leads.length === 1 ? `${leads[0].name}님은 카톡 친구에서 찾지 못했습니다. 카톡 이름에 번호가 없으면 ‘직접 고르기’로 연결해 주세요.` : `최근 담당 ${leads.length}명 중에 새로 추가할 카톡 친구가 없습니다.`);
}

/** searched: these people were looked up, so a friend whose name could not be read is one of them. Only friends whose name and number are one of these people's, read without a doubt. */
function pickFound(result: KakaoFriendList, leads: readonly Lead[], known: readonly string[], searched: boolean): { fresh: string[]; unreadable: number; doubtful: string[] } {
  const here = new Set(known);
  const times = new Map<string, number>();
  for (const { name } of result.friend_list) times.set(name, (times.get(name) ?? 0) + 1);
  const theirs = result.friend_list.filter(({ name }) => !here.has(name) && name.length <= 50 && leads.some((lead) => isSame(lead, name)));
  const poor = result.ocr_precise === false || (result.unchecked_count ?? 0) > 0;
  const fresh = theirs.filter(({ name, ocr_uncertain }) => !poor && !ocr_uncertain && times.get(name) === 1).map(({ name }) => name);
  const sure = new Set(fresh);
  const doubtful = [...new Set(theirs.map(({ name }) => name))].filter((name) => !sure.has(name));
  return { fresh, doubtful, unreadable: searched ? (result.unreadable_count ?? 0) : 0 };
}
