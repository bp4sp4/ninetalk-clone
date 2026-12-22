import { timingSafeEqual } from "node:crypto";
import { getRules } from "@/lib/auto/store";
import { setAway, setPaused } from "@/lib/auto/control";
import { getFriendWatch } from "@/lib/auto/friends";

/**
 * Only for the desktop app's main process, which makes the key at every start. POST { paused?, away? }: stops or resumes
 * automatic sending; says for how many seconds nobody has touched the PC. Answers whether any notice is on, so the app
 * can keep the PC from going to sleep, and whether new friends are looked for, which needs `away`.
 */
export async function POST(request: Request) {
  const key = Buffer.from(process.env.NINETALK_CONTROL_KEY ?? "");
  const given = Buffer.from(request.headers.get("x-ninetalk-control") ?? "");
  if (key.length < 16 || given.length !== key.length || !timingSafeEqual(given, key)) return new Response(null, { status: 404 });
  const body = (await request.json().catch(() => null)) as { paused?: unknown; away?: unknown } | null;
  if (typeof body?.paused === "boolean") await setPaused(body.paused);
  if (typeof body?.away === "number") setAway(body.away);
  return Response.json({ rulesOn: getRules().some((rule) => rule.enabledAt !== null), friendsOn: getFriendWatch().on });
}
