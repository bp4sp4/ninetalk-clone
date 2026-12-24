import { readFile } from "node:fs/promises";
import path from "node:path";
import { requireUser } from "@/lib/auth";
import { DATA_DIR, db } from "@/lib/db";

/** GET ?id= gives a photo or file kept with a saved text (내 문구), to attach it again. */
export async function GET(request: Request) {
  const user = await requireUser();
  const id = Number(new URL(request.url).searchParams.get("id"));
  const file = Number.isInteger(id)
    ? (db.prepare("SELECT f.path FROM saved_text_files f JOIN saved_texts t ON t.id = f.text_id WHERE f.id = ? AND t.user_id = ?").get(id, user.id) as { path: string } | undefined)
    : undefined;
  const bytes = file && (await readFile(path.join(DATA_DIR, file.path)).catch(() => null));
  if (!bytes) return new Response(null, { status: 404 });
  // Never shown as a page of this app: the screen reads the bytes and knows the type from the list.
  return new Response(new Uint8Array(bytes), {
    headers: { "Content-Type": "application/octet-stream", "Content-Disposition": "attachment", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" },
  });
}
