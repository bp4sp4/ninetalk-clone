import { timingSafeEqual } from "node:crypto";
import { getRules } from "@/lib/auto/store";
import { setPaused } from "@/lib/auto/control";

/**
 * Only for the desktop app's main process, which makes the key at every start. POST { paused? }: stops or resumes
 * automatic sending. Answers whether any notice is on, so the app can keep the PC from going to sleep.
 */
export async function POST(request: Request) {
  const key = Buffer.from(process.env.NINETALK_CONTROL_KEY ?? "");
  const given = Buffer.from(request.headers.get("x-ninetalk-control") ?? "");
  if (key.length < 16 || given.length !== key.length || !timingSafeEqual(given, key)) return new Response(null, { status: 404 });
  const body = (await request.json().catch(() => null)) as { paused?: unknown } | null;
  if (typeof body?.paused === "boolean") await setPaused(body.paused);
  return Response.json({ rulesOn: getRules().some((rule) => rule.enabledAt !== null) });
}
