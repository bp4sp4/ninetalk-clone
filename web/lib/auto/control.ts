import "server-only";
// The desktop app stops automatic sending before it quits or locks: stopping the PC program's current job alone would
// let the next announced notice start (desktop/main.js, app/api/auto/control).
type Control = { paused: boolean; starting: boolean; away?: { seconds: number; at: number }; reading?: boolean };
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

/** Resolves once no send is about to start any more (or after 40 s: longer than the PC program may take to answer). */
export async function setPaused(value: boolean) {
  control.paused = value;
  for (let i = 0; value && control.starting && i < 200; i++) await new Promise((resolve) => setTimeout(resolve, 200));
}
