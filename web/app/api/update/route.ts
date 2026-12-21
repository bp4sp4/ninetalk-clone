import { requireUser } from "@/lib/auth";
import { newerRelease } from "@/lib/update";

const RELEASES = "https://api.github.com/repos/bp4sp4/ninetalk-clone/releases?per_page=20";
/** The page answers 60 times an hour for a whole office behind one address, so each PC asks seldom. */
// A little under 3 hours and 30 minutes: the page on screen asks every 30 minutes, and must not come just too early.
const CHECK_MS = (3 * 60 - 5) * 60_000;
const RETRY_MS = 25 * 60_000;

let releases: unknown = null;
let nextCheck = 0;
let checking: Promise<void> | null = null;

async function check() {
  nextCheck = Date.now() + RETRY_MS;
  try {
    const res = await fetch(RELEASES, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "update-check" },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return;
    releases = await res.json();
    nextCheck = Date.now() + CHECK_MS;
  } catch {
    // No internet: the last answer stays, and it is asked again later. Not worth telling anybody.
  }
}

/** A newer version of the desktop app, or null. The app passes its own version (desktop/main.js); without it: null. */
export async function GET() {
  await requireUser();
  const current = process.env.NINETALK_APP_VERSION ?? "";
  if (current && Date.now() >= nextCheck) checking ??= check().finally(() => (checking = null));
  await checking;
  return Response.json({ update: newerRelease(releases, current, process.platform) }, { headers: { "Cache-Control": "no-store" } });
}
