import { askedNow, foundNow, isLooking, isReading } from "@/lib/auto/control";
import { findNow } from "@/lib/auto/find";
import { autoStatus, cancelRun } from "@/lib/auto/status";
import { requireUser } from "@/lib/auth";

// Not server actions: those wait for one another, so "보내지 않기" could sit behind a slow reload until the notice is out.

export async function GET() {
  await requireUser();
  return Response.json({ ...autoStatus(), readingFriends: isReading() || findNow().on || isLooking(), askedFriends: askedNow() > 0, foundFriends: foundNow(), finding: findNow() }, { headers: { "Cache-Control": "no-store" } });
}

/** POST { cancel: run id } */
export async function POST(request: Request) {
  await requireUser();
  // JSON only: another website cannot send that here without being refused by the browser first.
  if (!request.headers.get("content-type")?.startsWith("application/json")) return new Response(null, { status: 415 });
  const body = (await request.json().catch(() => null)) as { cancel?: unknown } | null;
  if (!Number.isInteger(body?.cancel)) return new Response(null, { status: 400 });
  return Response.json({ canceled: cancelRun(body!.cancel as number) });
}
