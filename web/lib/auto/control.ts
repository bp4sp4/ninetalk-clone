import "server-only";
// The desktop app stops automatic sending before it quits or locks: stopping the PC program's current job alone would
// let the next announced notice start (desktop/main.js, app/api/auto/control).
type Control = { paused: boolean; starting: boolean; away?: { seconds: number; at: number }; reading?: boolean; asked?: number; presses?: number; found?: Found[]; looking?: boolean };
/** A new name seen while the friends are still being read. */
export type Found = { name: string; uncertain: boolean };
const control = ((globalThis as unknown as { ninetalkAutoControl?: Control }).ninetalkAutoControl ??= { paused: false, starting: false });

export const isPaused = () => control.paused;
/** True from claiming a run until the PC program has answered: a send may be about to start. */
export const setStarting = (value: boolean) => void (control.starting = value);

/** The desktop app says every 2 seconds how long nobody has touched the PC, once it is a while (desktop/main.js). */
export const setAway = (seconds: number) => void (control.away = { seconds, at: Date.now() });
/** 0 when that is not known (any more). */
export const awaySeconds = () => (control.away && Math.abs(Date.now() - control.away.at) < 10_000 ? control.away.seconds : 0);

/** The friends are being read by itself (friends.ts), not because somebody asked for it. */
export const setReading = (value: boolean) => void (control.reading = value);
export const isReading = () => control.reading === true;

/** One friend is being looked up by name (look.ts). */
export const setLooking = (value: boolean) => void (control.looking = value);
export const isLooking = () => control.looking === true;

/**
 * Somebody pressed "지금 찾기": the friends are read although the PC is in use, until it is done or they stop it. Each
 * press has its own number, so a reading that is still stopping does not end the next one.
 */
export const ask = () => void (control.asked = control.presses = (control.presses ?? 0) + 1);
export const endAsked = () => void (control.asked = 0);
/** The press that is waiting or being worked on; 0: none. */
export const askedNow = () => control.asked ?? 0;

/** What "지금 찾기" has come across so far, to be added without waiting for the end of the list. */
export const setFound = (found: Found[]) => void (control.found = found);
export const foundNow = () => control.found ?? [];

/** Resolves once no send is about to start any more (or after 40 s: longer than the PC program may take to answer). */
export async function setPaused(value: boolean) {
  control.paused = value;
  for (let i = 0; value && control.starting && i < 200; i++) await new Promise((resolve) => setTimeout(resolve, 200));
}
