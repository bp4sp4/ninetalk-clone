// Which of the KakaoTalk friends just read are new and may be registered without asking. Pure, like rules.ts.

export type ReadFriend = { name: string; ocr_uncertain?: boolean };

/** More new names than this at once are not new friends: another KakaoTalk account is logged in, or the reading went wrong. */
export const MOST_AT_ONCE = 30;
const MAX_NAME_LENGTH = 50;

/** Names are compared without spaces: where they are is guessed when a name is read off the screen. */
export const plain = (name: string) => name.replace(/\s/g, "");

export type Judged = {
  /** New for certain. */
  fresh: string[];
  /** Not seen before, but for a person to look at. */
  doubtful: string[];
  /** Too many to believe: nobody may be added. */
  tooMany: boolean;
};

/**
 * known: names registered here, seen in KakaoTalk before, or already waiting for a person to look at them.
 * grown: by how many friends KakaoTalk's own number went up. A friend who only changed their name, or was not read
 * before, is a name never seen too, but does not make it go up: then nobody can say which of the names are new.
 * last: the names read lately. When one of them is missing now, somebody may have changed their name while the
 * friend the number went up by was not read: nobody can say either.
 * doubted: why else a name needs a person to look at it.
 */
export function judge(read: readonly ReadFriend[], known: readonly string[], grown: number, doubted: (name: string) => boolean, last: readonly string[] = []): Judged {
  const before = new Set(known.map(plain));
  const byName = new Map<string, { count: number; uncertain: boolean }>();
  for (const { name, ocr_uncertain } of read) {
    if (!name.trim() || before.has(plain(name))) continue;
    const entry = byName.get(name) ?? { count: 0, uncertain: false };
    byName.set(name, { count: entry.count + 1, uncertain: entry.uncertain || ocr_uncertain === true });
  }
  const unknown = [...byName.values()].reduce((sum, { count }) => sum + count, 0);
  const now = new Set(read.map(({ name }) => plain(name)));
  const unsure = unknown > grown || last.some((name) => !now.has(plain(name)));
  const fresh: string[] = [];
  const doubtful: string[] = [];
  for (const [name, { count, uncertain }] of byName) {
    (unsure || uncertain || count > 1 || name !== name.trim() || name.length > MAX_NAME_LENGTH || doubted(name) ? doubtful : fresh).push(name);
  }
  return { fresh, doubtful, tooMany: unknown > MOST_AT_ONCE || (unknown > 5 && unknown > read.length / 2) };
}

/** Names not known before (plain ones in `before`), each once, in the order they were read. */
export function newNames(read: readonly ReadFriend[], before: ReadonlySet<string>): { name: string; uncertain: boolean }[] {
  const names = new Map<string, boolean>();
  for (const { name, ocr_uncertain } of read) {
    if (name.trim() && name.length <= MAX_NAME_LENGTH && !before.has(plain(name))) names.set(name, names.get(name) === true || ocr_uncertain === true);
  }
  return [...names].map(([name, uncertain]) => ({ name, uncertain }));
}

/** The list can be remembered as "the friends there are now". A row or two may be missed on the way. */
export const isWhole = (read: number, unreadable: number, shown: number) => read > 0 && read + unreadable >= shown * 0.98;
