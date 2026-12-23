import { lookUp, stopLook } from "@/lib/auto/look";
import { requireUser } from "@/lib/auth";

// Not a server action: those wait for one another, and this takes seconds.

/** POST { query } answers once KakaoTalk was searched; { stop: true } ends that early. */
export async function POST(request: Request) {
  const user = await requireUser();
  // JSON only: another website cannot send that here without being refused by the browser first.
  if (!request.headers.get("content-type")?.startsWith("application/json")) return new Response(null, { status: 415 });
  const body = (await request.json().catch(() => null)) as { query?: unknown; stop?: unknown } | null;
  if (body?.stop === true) {
    stopLook();
    return Response.json({ ok: true });
  }
  const query = typeof body?.query === "string" ? body.query.trim() : "";
  if (query.length < 2 || query.length > 50) return new Response(null, { status: 400 });
  return Response.json(await lookUp(user.id, query), { headers: { "Cache-Control": "no-store" } });
}
