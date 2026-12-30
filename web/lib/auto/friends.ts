import "server-only";
// Registers new KakaoTalk friends by itself. Reading the friends moves KakaoTalk's window, so it is done only while nobody
// uses the PC, stops as soon as somebody is back, and never gets in the way of a send. On a PC that is always in use,
// "지금 찾기" reads them right away.
//
// Only friends who came after it was turned on are added: the ones there at that time are remembered (seen_friends), and
// whoever of them was not registered was left out on purpose. Nobody is ever removed or renamed. When it is not certain
// that a name is a new friend's (new-friends.ts), it is shown on the friends page for a person to decide.
import { upsertLocalUser } from "../auth";
import { DAEMON_STATE_LABELS, DaemonError, findFriends, getDaemonStatus, getSyncedFriends, KAKAO_BLOCKING_STATES, startFriendSync, stopFriendSync, type KakaoFriendList } from "../daemon";
import { db, getSetting, setSetting, transaction } from "../db";
import { registerFriends } from "../friends-store";
import { findPayer } from "../payers";
import { currentSnapshot } from "../students";
import { askedNow, awaySeconds, endAsked, foundNow, isLooking, isPaused, setFound, setReading } from "./control";
import { isWhole, judge, newNames, newOnes, plain } from "./new-friends";
import { runsWith } from "./store";

const TICK_MS = 5000;
const POLL_MS = 1000;
/** Nobody has touched the PC for this long. */
const AWAY_SECONDS = 180;
const CHECK_MS = 60 * 60_000;
/** After a reading that was stopped or failed. */
const RETRY_MS = 15 * 60_000;
/** After somebody else's reading or a send, whose page may still have to fetch the result. */
const REST_MS = 60_000;
/** The PC program not answering this many times in a row: give up. */
const LOST_POLLS = 30;
const KEPT_NAMES = 50;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type FriendWatch = {
  on: boolean;
  /** When it was turned on; 0: never. */
  since: number;
  /** New friends go into this group. */
  groupId: number | null;
  /** The friends there were at the start are remembered: from now on, new ones are added. */
  ready: boolean;
  /** KakaoTalk's own number of friends at that reading. */
  total: number;
  /** The last reading that worked. */
  checkedAt: number | null;
  /** What the last try has to say. */
  note: string;
  /** Newest first. */
  added: { name: string; at: number }[];
  /** New names that need a person to look at them. They stay until they are registered or dismissed. */
  doubtful: string[];
};

const OFF: FriendWatch = { on: false, since: 0, groupId: null, ready: false, total: 0, checkedAt: null, note: "", added: [], doubtful: [] };

export function getFriendWatch(): FriendWatch {
  try {
    return { ...OFF, ...(JSON.parse(getSetting("friend_watch") ?? "{}") as Partial<FriendWatch>) };
  } catch {
    return OFF;
  }
}
const change = (fields: Partial<FriendWatch>) => setSetting("friend_watch", JSON.stringify({ ...getFriendWatch(), ...fields }));

export const setWatchGroup = (groupId: number | null) => change({ groupId });

/** Turned on, it starts over: the friends there are then are the ones it knows. */
export function setWatchOn(on: boolean) {
  if (on === getFriendWatch().on) return;
  transaction(() => {
    if (on) db.prepare("DELETE FROM seen_friends").run();
    change(on ? { on, since: Date.now(), ready: false, checkedAt: null, note: "", doubtful: [] } : { on, note: "", doubtful: [] });
  });
}

/** One of the new names on the way through the list: whoever is waiting for it need not wait for the end. */
export function addFound(userId: number, name: string): boolean {
  if (!foundNow().some((found) => found.name === name)) return false;
  const watch = getFriendWatch();
  transaction(() => {
    const { added } = registerFriends(userId, [name], "Honorific", groupOf(userId, watch));
    change({ added: [...added.map((one) => ({ name: one, at: Date.now() })), ...watch.added].slice(0, KEPT_NAMES), doubtful: watch.doubtful.filter((one) => one !== name) });
  });
  setFound(foundNow().filter((found) => found.name !== name));
  return true;
}

/** These are not to be added: they are not new any more. */
export function dismissDoubtful() {
  const see = db.prepare("INSERT OR IGNORE INTO seen_friends (name) VALUES (?)");
  transaction(() => {
    for (const name of getFriendWatch().doubtful) see.run(name);
    change({ doubtful: [] });
  });
}

/** The group new friends go into, when it is still there. */
export const groupOf = (userId: number, { groupId }: FriendWatch) =>
  groupId === null ? undefined : (db.prepare("SELECT id FROM groups WHERE id = ? AND user_id = ?").get(groupId, userId) as { id: number } | undefined)?.id;

/** A send is announced or going out: KakaoTalk is needed for it. */
export const sendComing = () => runsWith("planned").length > 0 || runsWith("sending").length > 0;
/** asked: the press of "지금 찾기" it is for, or 0; it may go on until that is taken back. */
const mayRead = (since: number, asked: number) => {
  const watch = getFriendWatch();
  return watch.on && watch.since === since && !isPaused() && (asked ? askedNow() === asked : awaySeconds() >= AWAY_SECONDS) && !sendComing();
};

/** Of the watch turned on at `since`: turned on anew, it need not wait. */
let lastTry = { since: 0, at: 0 };
/** When the PC program was last seen busy with something else. */
let busyAt = 0;

const say = (note: string) => {
  if (getFriendWatch().note !== note) change({ note });
};
const failed = (why?: string | null) => say(`지난번에는 카톡 친구 목록을 끝까지 읽지 못했습니다${why ? `: ${why}` : ""} — 잠시 뒤 다시 확인합니다.`);

/** Asked again until it stops: a send has to wait for it. The Mac program ends by itself in a few seconds. */
async function stop() {
  for (let i = 0; i < 10; i++) {
    await stopFriendSync().catch(() => {});
    await sleep(POLL_MS);
    const status = await getDaemonStatus().catch(() => null);
    if (status && status.status !== "GetKaoFriends") return;
  }
}

async function check(asked: number) {
  const { since, checkedAt } = getFriendWatch();
  if (asked && sendComing()) return say("곧 보낼 카톡이 있어 확인하지 못했습니다. 다 보낸 뒤 다시 눌러 주세요.");
  if (!mayRead(since, asked)) return;
  // abs: the clock may have been set back.
  if (!asked && ((lastTry.since === since && Math.abs(Date.now() - lastTry.at) < RETRY_MS) || (checkedAt !== null && Math.abs(Date.now() - checkedAt) < CHECK_MS))) return;
  const before = await getDaemonStatus().catch(() => null);
  if (!before) return say("PC 프로그램에 연결되지 않아 확인하지 못했습니다.");
  if (before.status !== "Ready") {
    if (KAKAO_BLOCKING_STATES.has(before.status)) say(`카카오톡이 준비되지 않아 확인하지 못했습니다: ${DAEMON_STATE_LABELS[before.status]}`);
    else {
      busyAt = Date.now();
      if (asked) say(`PC 프로그램이 다른 일을 하고 있어 확인하지 못했습니다: ${DAEMON_STATE_LABELS[before.status] ?? "작업 중"}. 끝난 뒤 다시 눌러 주세요.`);
    }
    return;
  }
  if (before.kakao_account === "sandboxed") {
    if (asked) say("이 PC의 카카오톡에서는 친구 목록을 읽을 수 없습니다.");
    return;
  }
  if (!asked && Math.abs(Date.now() - busyAt) < REST_MS) return;

  const userId = upsertLocalUser();
  const known = [...registeredNames(userId), ...seenNames(), ...getFriendWatch().doubtful];
  if (!mayRead(since, asked)) return;
  if (isLooking()) return asked ? say("이름으로 친구를 찾고 있어 확인하지 못했습니다. 끝난 뒤 다시 눌러 주세요.") : undefined;
  lastTry = { since, at: Date.now() };
  if (asked) say("");
  setReading(true);
  try {
    const result = await read(since, known, asked);
    if (!result && asked && askedNow() === asked) {
      if (sendComing()) say("곧 보낼 카톡이 있어 확인을 멈췄습니다. 다 보낸 뒤 다시 눌러 주세요.");
      else if (!getFriendWatch().note) say("카톡 친구 목록을 읽지 못했습니다. 카카오톡이 열려 있는지 보고 다시 눌러 주세요.");
    }
    const watch = getFriendWatch();
    if (result && watch.on && watch.since === since) take(userId, watch, result);
  } finally {
    setReading(false);
    setFound([]);
  }
}

/** Only the end of the list was read: all the new friends were there. */
type Reading = KakaoFriendList & { part?: boolean };

/**
 * New names from the end of the list, as many as KakaoTalk's number went up by. The old KakaoTalk's are read off the
 * screen and one may be a known name misread: they are looked up in its search first. null: not (all) of them are there.
 */
async function sure(names: string[], enough: (list: KakaoFriendList) => boolean, list: KakaoFriendList, known: string[], goesOn: () => boolean): Promise<Reading | null> {
  const total = { kakao_friend_count: list.shown_count, part: true };
  if (!list.unchecked_count) return { ...list, ...total };
  try {
    await findFriends(names.map((name) => [name]), known);
  } catch (error) {
    if (!(error instanceof DaemonError && error.refused)) await stop();
    return null;
  }
  for (let silent = 0; silent < LOST_POLLS; ) {
    await sleep(POLL_MS);
    if (!goesOn()) {
      await stop();
      return null;
    }
    const status = await getDaemonStatus().catch(() => null);
    if (status === null) silent++;
    else if (status.status !== "GetKaoFriends") {
      const found = status.status === "Ready" && !status.last_error ? await getSyncedFriends().catch(() => null) : null;
      // Those of them known already were counted in the first list only.
      const all = found && { ...found, friend_list: [...found.friend_list, ...list.friend_list.filter(({ name }) => !names.includes(name))] };
      return all && !found.unchecked_count && enough(all) ? { ...all, ...total } : null;
    }
  }
  return null;
}

/** The friends KakaoTalk shows now; null when the reading was refused, stopped or failed. */
async function read(since: number, known: string[], asked: number, whole = false): Promise<Reading | null> {
  const watch = getFriendWatch();
  // Somebody waits for it: from the bottom up, and no further than needed.
  const short = asked > 0 && watch.ready && !whole;
  const seen = new Set([...seenNames(), ...watch.doubtful].map(plain));
  const byHand = new Set(registeredNames(upsertLocalUser()).map(plain).filter((name) => !seen.has(name)));
  const last = lastNames().map(([name]) => name);
  const ones = (list: KakaoFriendList) => (list.shown_count && list.shown_count > watch.total ? newOnes(list.friend_list, before, byHand, list.shown_count - watch.total, last) : null);
  try {
    // Names it knows need not be looked up in KakaoTalk again (Windows): that is what takes long.
    await startFriendSync("Start-all", undefined, [...new Set(known)], short ? watch.total : undefined);
  } catch (error) {
    // No clear answer: it may have started all the same. When it is refused, what runs there is somebody else's.
    if (!(error instanceof DaemonError && error.refused)) await stop();
    else if (asked) say(`PC 프로그램이 읽기를 시작하지 못했습니다: ${error.message}`);
    return null;
  }
  const before = new Set(known.map(plain));
  let silent = 0;
  for (;;) {
    await sleep(POLL_MS);
    if (!mayRead(since, asked)) {
      await stop();
      return null;
    }
    const status = await getDaemonStatus().catch(() => null);
    if (status === null) {
      if (++silent >= LOST_POLLS) return null;
      continue;
    }
    silent = 0;
    if (status.status === "GetKaoFriends") {
      if (asked && getFriendWatch().ready) {
        const soFar = await getSyncedFriends().catch(() => null);
        const added = new Set(registeredNames(upsertLocalUser()));
        if (soFar) setFound(newNames(soFar.friend_list, before).filter(({ name }) => !added.has(name)));
        const names = short && soFar && typeof status.current_check_cnt !== "number" ? ones(soFar) : null;
        if (soFar && names) {
          await stop();
          const found = await sure(names, (list) => ones({ ...list, shown_count: soFar.shown_count }) !== null, soFar, known, () => mayRead(since, asked));
          if (found) return found;
          return mayRead(since, asked) ? read(since, known, asked, true) : null;
        }
      }
      // The list is read and its names are being looked up now, which can take half an hour. To remember who is there,
      // the names as they were read will do: they are read the same way next time.
      if (getFriendWatch().ready || typeof status.current_check_cnt !== "number") continue;
      const list = await getSyncedFriends().catch(() => null);
      if (list === null) continue;
      await stop();
      return list;
    }
    if (status.status !== "Ready" || status.last_error) {
      failed(status.last_error);
      return null;
    }
    return getSyncedFriends().catch(() => null);
  }
}

/** The names read lately, and how many readings ago: one that was only missed once may be back under another name. */
const lastNames = () => JSON.parse(getSetting("friend_watch_names") ?? "[]") as [name: string, ago: number][];
const NAMES_KEPT_FOR = 3;
function keepNames(friends: readonly { name: string }[], before: readonly [name: string, ago: number][]) {
  const read = new Set(friends.map(({ name }) => name));
  const missing = before.filter(([name, ago]) => !read.has(name) && ago + 1 < NAMES_KEPT_FOR).map(([name, ago]) => [name, ago + 1]);
  setSetting("friend_watch_names", JSON.stringify([...[...read].map((name) => [name, 0]), ...missing]));
}

const registeredNames = (userId: number) => (db.prepare("SELECT name FROM friends WHERE user_id = ?").all(userId) as { name: string }[]).map((row) => row.name);
const seenNames = () => (db.prepare("SELECT name FROM seen_friends").all() as { name: string }[]).map((row) => row.name);

/** Remembers the friends (the first time), or registers the new ones. */
function take(userId: number, watch: FriendWatch, result: Reading) {
  const friends = result.friend_list;
  const total = result.kakao_friend_count ?? null;
  const now = Date.now();
  if (result.ocr_precise === false) return change({ checkedAt: now, note: "이 PC에서는 이름을 정확히 읽을 수 없어 자동으로 추가하지 않습니다. ‘카톡 친구 불러오기’로 확인해 주세요." });
  // No number: the reading was stopped on the way.
  if (total === null) return failed();
  const registered = registeredNames(userId);
  const see = db.prepare("INSERT OR IGNORE INTO seen_friends (name) VALUES (?)");

  if (!watch.ready) {
    if (!isWhole(friends.length, result.unreadable_count ?? 0, total)) return failed(`${total}명 중 ${friends.length}명만 읽음`);
    const here = new Set(registered);
    const left = new Set(friends.map((friend) => friend.name).filter((name) => !here.has(name))).size;
    transaction(() => {
      for (const { name } of friends) see.run(name);
      keepNames(friends, []);
      change({ ready: true, total, checkedAt: now, doubtful: [], note: left > 0 ? `켤 때 이미 있던 카톡 친구 중 등록하지 않은 ${left}명은 추가하지 않았습니다. 그중에 넣을 사람이 있으면 ‘카톡 친구 불러오기’로 추가해 주세요.` : "" });
    });
    return;
  }

  const seen = seenNames();
  const before = new Set([...seen, ...watch.doubtful].map(plain));
  const here = new Set(registered.map(plain));
  // Those of them registered by hand meanwhile are some of the friends the number went up by.
  const byHand = new Set(friends.map((friend) => plain(friend.name)).filter((name) => here.has(name) && !before.has(name))).size;
  const grown = Math.max(0, total - watch.total - byHand);
  /** Names that were not looked up in KakaoTalk may be misread. */
  const unchecked = (result.unchecked_count ?? 0) > 0;
  const payers = currentSnapshot()?.payers ?? [];
  const { fresh, doubtful, tooMany } = judge(friends, [...registered, ...seen, ...watch.doubtful], grown, (name) => unchecked || ["number", "misread"].includes(findPayer(name, payers)?.how ?? ""), result.part ? [] : lastNames().map(([name]) => name));
  if (tooMany) {
    return change({ checkedAt: now, note: `처음 보는 이름이 한꺼번에 ${fresh.length + doubtful.length}명 나와 추가하지 않았습니다. 다른 카카오톡 계정이 아닌지 확인하고 ‘카톡 친구 불러오기’로 추가해 주세요. 추가하지 않으려면 껐다가 다시 켜 주세요.` });
  }
  const lost = grown - fresh.length - doubtful.length;
  transaction(() => {
    const { added } = registerFriends(userId, fresh, "Honorific", groupOf(userId, watch));
    const waiting = [...watch.doubtful.filter((name) => !here.has(plain(name))), ...doubtful];
    // Also the ones registered by hand: deleted here later, they must not come back.
    const skip = new Set(waiting.map(plain));
    for (const { name } of friends) if (!skip.has(plain(name))) see.run(name);
    if (result.part) setSetting("friend_watch_names", JSON.stringify([...lastNames(), ...fresh.map((name) => [name, 0])]));
    else keepNames(friends, lastNames());
    change({
      total,
      checkedAt: now,
      note: lost > 0 ? `카톡 친구가 ${lost}명 더 늘었는데 새 이름을 찾지 못했습니다. 이미 있는 친구와 이름이 같을 수 있으니 카카오톡에서 확인해 주세요.` : "",
      doubtful: waiting,
      added: [...added.map((name) => ({ name, at: now })), ...watch.added].slice(0, KEPT_NAMES),
    });
    if (added.length > 0) console.log(`friends: ${added.length} new`);
  });
}

const global = globalThis as unknown as { ninetalkFriends?: boolean };

/** Only the desktop app starts it: it is the one that knows whether somebody is at the PC. */
export function startFriendWatcher() {
  if (process.env.NINETALK_AUTO !== "1" || global.ninetalkFriends) return;
  global.ninetalkFriends = true;
  void (async () => {
    for (;;) {
      const asked = askedNow();
      try {
        await check(asked);
      } catch (error) {
        console.error("friends: check failed", error instanceof Error ? error.message : "unknown");
      } finally {
        if (asked && askedNow() === asked) endAsked();
      }
      for (let waited = 0; waited < TICK_MS && !askedNow(); waited += POLL_MS) await sleep(POLL_MS);
    }
  })();
}
