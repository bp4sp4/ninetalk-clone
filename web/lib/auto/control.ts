import "server-only";
// The desktop app stops automatic sending before it quits or locks: stopping the PC program's current job alone would
// let the next announced notice start (desktop/main.js, app/api/auto/control).
type Control = { paused: boolean; starting: boolean };
const control = ((globalThis as unknown as { ninetalkAutoControl?: Control }).ninetalkAutoControl ??= { paused: false, starting: false });

export const isPaused = () => control.paused;
/** True from claiming a run until the PC program has answered: a send may be about to start. */
export const setStarting = (value: boolean) => void (control.starting = value);

/** Resolves once no send is about to start any more (or after 40 s: longer than the PC program may take to answer). */
export async function setPaused(value: boolean) {
  control.paused = value;
  for (let i = 0; value && control.starting && i < 200; i++) await new Promise((resolve) => setTimeout(resolve, 200));
}
