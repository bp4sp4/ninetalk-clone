// Message attachments: images (sent as photos) and other files (sent as KakaoTalk files).
// Shared by the compose screen and the server action, so both apply the same rules.

// As many files as wanted. The PC program takes these sizes too (daemon HttpServer.cs, daemon-mac server.mjs).
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;
/** All attachments of one message together: the upload (next.config.ts) and the hand-over to the PC program carry them at once. */
export const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
/** PC programs up to 0.1.18 take no more than this many ("multi" in /status: no such limit). */
export const OLD_MAX_ATTACHMENTS = 5;

export const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Programs and scripts: KakaoTalk refuses or warns about them, and they have no place in a bulk message. */
const BLOCKED_EXTENSIONS = new Set(["exe", "msi", "bat", "cmd", "com", "scr", "ps1", "vbs", "js", "jse", "wsf", "dll", "lnk", "app", "pkg", "dmg", "sh", "command"]);

export const isImageType = (mime: string) => IMAGE_TYPES.has(mime);

/** Photos go out before other files (lib/jobs.ts): this is the order they are sent in. */
export function inSendOrder<T>(items: T[], isImage: (item: T) => boolean): T[] {
  return [...items.filter(isImage), ...items.filter((item) => !isImage(item))];
}

/** One place up (-1) or down (1) among its own kind, in send order; null where it cannot go. */
export function moved<T>(items: T[], index: number, by: -1 | 1, isImage: (item: T) => boolean): T[] | null {
  const to = index + by;
  if (to < 0 || to >= items.length || isImage(items[to]) !== isImage(items[index])) return null;
  const next = [...items];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

/** Why a file cannot be attached, or null when it can. */
export function attachmentProblem(file: { name: string; type: string; size: number }): string | null {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (BLOCKED_EXTENSIONS.has(extension)) return `실행 파일은 보낼 수 없습니다: ${file.name}`;
  if (file.size === 0) return `빈 파일입니다: ${file.name}`;
  if (isImageType(file.type)) return file.size > MAX_IMAGE_BYTES ? `사진은 한 장에 10MB까지입니다: ${file.name}` : null;
  return file.size > MAX_DOCUMENT_BYTES ? `파일은 하나에 50MB까지입니다: ${file.name}` : null;
}

/** Why these cannot be attached together, or null when they can. */
export function attachmentsProblem(files: readonly { name: string; type: string; size: number }[]): string | null {
  for (const file of files) {
    const problem = attachmentProblem(file);
    if (problem) return problem;
  }
  return totalProblem(files.reduce((sum, file) => sum + file.size, 0));
}

export const totalProblem = (total: number): string | null =>
  total > MAX_TOTAL_BYTES ? `사진·파일은 개수 제한 없이 합쳐서 100MB까지입니다(지금 ${formatBytes(total)}).` : null;

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}
