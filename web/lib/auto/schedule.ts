// When a notice may go out on its own. Pure, like rules.ts.

/** The cancel window: a run is announced this long before it goes out. */
export const NOTICE_MINUTES = 5;
/** Later than this after its time, a run is "missed" and only goes out when someone presses the button. */
export const GRACE_MINUTES = 60;
/** Days without the app for which missed notices are still listed. */
export const LOOK_BACK_DAYS = 7;

export const isSendTime = (value: unknown): value is string =>
  typeof value === "string" && /^\d{2}:[0-5]\d$/.test(value) && value >= "08:00" && value <= "20:59";

const pad = (value: number) => String(value).padStart(2, "0");
export const localDate = (now: Date) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
/** "YYYY-MM-DD HH:MM" in local time, to compare with the SD site's times. */
export const localMinute = (now: Date) => `${localDate(now)} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
export const atTime = (date: string, time: string) => new Date(`${date}T${time}:00`);

export type Phase = "early" | "open" | "missed";
/** early: nothing to do yet; open: announce it (and then send); missed: too late to start on its own. */
export function phaseOf(now: Date, date: string, time: string): Phase {
  const due = atTime(date, time).getTime();
  if (now.getTime() < due - NOTICE_MINUTES * 60_000) return "early";
  return now.getTime() <= due + GRACE_MINUTES * 60_000 ? "open" : "missed";
}

/** At its time, but never with less than the full cancel window (the app may have been opened late). */
export const sendAtFor = (now: Date, date: string, time: string) =>
  new Date(Math.max(atTime(date, time).getTime(), now.getTime() + NOTICE_MINUTES * 60_000));
