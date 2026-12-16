import "server-only";
// Send jobs in the database and on disk, shared by the pages (lib/actions.ts, lib/student-actions.ts) and the
// automatic notices (lib/auto/runner.ts), which run without a request.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { MAX_ATTACHMENTS, MAX_TOTAL_BYTES, attachmentProblem, isImageType } from "./attachments";
import { getSendResult } from "./daemon";
import { DATA_DIR, db, transaction } from "./db";
import { LEGACY_INTERVAL_MS, speedRateFor, type SendMode, type SpeedSetting } from "./send-speed";

export type StoredFile = { file_name: string; mime: string; size: number; path: string };

const safeFileName = (name: string) => name.replace(/[^\w.\-가-힣]+/g, "_").slice(-80) || "image";

/** The files of a form, or why they cannot be attached. */
export function filesOf(formData: FormData): { files: File[]; problem: string | null } {
  const files = formData.getAll("files").filter((file): file is File => file instanceof File && file.size > 0);
  return { files, problem: attachmentsProblem(files) };
}

export function attachmentsProblem(files: { name: string; type: string; size: number }[]): string | null {
  if (files.length > MAX_ATTACHMENTS) return `사진·파일은 ${MAX_ATTACHMENTS}개까지 첨부할 수 있습니다.`;
  for (const file of files) {
    const problem = attachmentProblem(file as File);
    if (problem) return problem;
  }
  return files.reduce((sum, file) => sum + file.size, 0) > MAX_TOTAL_BYTES ? "첨부한 사진·파일은 합쳐서 25MB까지입니다." : null;
}

/** Writes uploads under DATA_DIR/uploads/<folder>; the returned paths are relative to DATA_DIR. */
export async function storeFiles(folder: string, files: File[]): Promise<StoredFile[]> {
  if (files.length === 0) return [];
  const dir = path.join(DATA_DIR, "uploads", folder);
  await mkdir(dir, { recursive: true });
  const stored: StoredFile[] = [];
  for (const [index, file] of files.entries()) {
    // The safe name is on disk only; the original name is kept for KakaoTalk.
    const filePath = path.join(dir, `${index + 1}-${safeFileName(file.name)}`);
    await writeFile(filePath, Buffer.from(await file.arrayBuffer()));
    // A file without a type (some browsers for .hwp) is stored as a plain file.
    stored.push({ file_name: file.name, mime: file.type || "application/octet-stream", size: file.size, path: path.relative(DATA_DIR, filePath) });
  }
  return stored;
}

/** Copies, so a job keeps its files when the notice they came from is changed. */
export async function copyStoredFiles(folder: string, files: StoredFile[]): Promise<StoredFile[]> {
  if (files.length === 0) return [];
  const dir = path.join(DATA_DIR, "uploads", folder);
  await mkdir(dir, { recursive: true });
  return Promise.all(
    files.map(async (file, index) => {
      // Numbered: files added to a notice at different times can have the same name on disk.
      const target = path.join(dir, `${index + 1}-${path.basename(file.path)}`);
      await copyFile(path.join(DATA_DIR, file.path), target);
      return { ...file, path: path.relative(DATA_DIR, target) };
    }),
  );
}

export function addJobFiles(jobId: number, files: StoredFile[]) {
  const insert = db.prepare("INSERT INTO send_job_files (job_id, file_name, mime, size, path) VALUES (?, ?, ?, ?, ?)");
  for (const file of files) insert.run(jobId, file.file_name, file.mime, file.size, file.path);
}

export type JobRecipient = { friendId?: number; name: string; senderType?: string; text: string };

/** Call inside transaction(). status "sending": a job the caller sends itself, so it cannot be started from 발송 내역. */
export function insertJob(job: {
  status?: "queued" | "sending";
  userId: number;
  title: string;
  honorific?: string;
  talkdown?: string;
  speed: SpeedSetting;
  imageFirst: boolean;
  recipients: JobRecipient[];
}): { id: number; recipientIds: number[] } {
  const { id } = db
    .prepare(
      `INSERT INTO send_jobs (user_id, title, honorific_text, talkdown_text, speed_rate, split_send_count, interval_ms, send_mode, image_first, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .get(
      job.userId,
      job.title,
      job.honorific ?? "",
      job.talkdown ?? "",
      speedRateFor(job.speed.intervalMs),
      job.speed.splitCount,
      job.speed.intervalMs,
      job.speed.mode,
      job.imageFirst ? 1 : 0,
      job.status ?? "queued",
    ) as { id: number };
  const insert = db.prepare("INSERT INTO send_job_recipients (job_id, friend_id, name, sender_type, text) VALUES (?, ?, ?, ?, ?) RETURNING id");
  const recipientIds = job.recipients.map(
    (recipient) => (insert.get(id, recipient.friendId ?? null, recipient.name, recipient.senderType ?? "Honorific", recipient.text) as { id: number }).id,
  );
  return { id, recipientIds };
}

// ---------- handing jobs to the PC program (contract: DAEMON_API.md "발송") ----------

export type SendPayload = {
  job_id: number;
  recipients: { id: number; name: string; text: string }[];
  images: { name: string; mime: string; data_base64: string }[];
  /** Other attachments, sent as KakaoTalk files after the images; only PC programs with "files" in /status take them. */
  files: { name: string; mime: string; data_base64: string }[];
  /** Images and files before the text. */
  image_first: boolean;
  /** Old 1~5 speed, still sent for PC programs that do not read interval_ms. */
  speed_rate: number;
  /** Recipients between KakaoTalk restarts ("restart" mode); null for none. */
  split_send_count: number | null;
  /** Pause after each recipient, in milliseconds. */
  interval_ms: number;
  /** "restart": restart PC KakaoTalk every split_send_count recipients; "normal": never. */
  send_mode: SendMode;
};

const SEND_ERRORS = new Set([
  "not_found",
  "duplicate_name",
  "room_mismatch",
  "send_failed",
  "kakao_not_ready",
  "input_not_empty",
  "partial_sent",
  "unknown_result",
  "dry_run",
]);

/** Loads the not-yet-sent part of a job for the PC program and marks the job as sending. */
export async function loadSendPayload(userId: number, jobId: number): Promise<{ ok: true; payload: SendPayload } | { ok: false; error: string }> {
  const job = db
    .prepare(
      "SELECT id, status, speed_rate, split_send_count, interval_ms, send_mode, image_first FROM send_jobs WHERE id = ? AND user_id = ?",
    )
    .get(jobId, userId) as
    | {
        id: number;
        status: string;
        speed_rate: number;
        split_send_count: number | null;
        interval_ms: number | null;
        send_mode: string | null;
        image_first: number;
      }
    | undefined;
  if (!job) return { ok: false, error: "발송 요청을 찾을 수 없습니다." };
  if (job.status !== "queued" && job.status !== "sending") return { ok: false, error: "대기 중인 요청만 보낼 수 있습니다." };

  const recipients = db
    .prepare("SELECT id, name, text FROM send_job_recipients WHERE job_id = ? AND status = 'pending' ORDER BY id")
    .all(jobId) as SendPayload["recipients"];
  if (recipients.length === 0) return { ok: false, error: "보낼 사람이 남아 있지 않습니다." };

  const files = db.prepare("SELECT file_name, mime, path FROM send_job_files WHERE job_id = ? ORDER BY id").all(jobId) as {
    file_name: string;
    mime: string;
    path: string;
  }[];
  const attachments = await Promise.all(
    files.map(async (file) => ({
      name: file.file_name,
      mime: file.mime,
      data_base64: (await readFile(path.join(DATA_DIR, file.path))).toString("base64"),
    })),
  );

  // Canceled while the files were being read: do not bring it back.
  const { changes } = db.prepare("UPDATE send_jobs SET status = 'sending' WHERE id = ? AND status IN ('queued', 'sending')").run(jobId);
  if (changes === 0) return { ok: false, error: "그사이 취소된 요청입니다." };
  return {
    ok: true,
    payload: {
      job_id: jobId,
      recipients: recipients.map((row) => ({ id: row.id, name: row.name, text: row.text })),
      images: attachments.filter((file) => isImageType(file.mime)),
      files: attachments.filter((file) => !isImageType(file.mime)),
      image_first: job.image_first === 1,
      speed_rate: job.speed_rate,
      split_send_count: job.split_send_count,
      // Jobs saved before interval_ms existed: interval from the old 1~5 speed, and no restarts.
      interval_ms: job.interval_ms ?? LEGACY_INTERVAL_MS[job.speed_rate] ?? 800,
      send_mode: job.send_mode === "restart" ? "restart" : "normal",
    },
  };
}

/** Stores results; finished: done if nobody is left, otherwise back to the queue. False: no such job. */
export function saveSendResults(
  userId: number,
  jobId: number,
  results: { id: number; status: "sent" | "failed"; error?: string }[],
  finished: boolean,
): boolean {
  if (!db.prepare("SELECT id FROM send_jobs WHERE id = ? AND user_id = ?").get(jobId, userId)) return false;
  transaction(() => {
    const update = db.prepare("UPDATE send_job_recipients SET status = ?, error = ? WHERE id = ? AND job_id = ?");
    for (const result of results.slice(0, 5000)) {
      if (!Number.isInteger(result.id) || (result.status !== "sent" && result.status !== "failed")) continue;
      const error = result.status === "failed" ? (SEND_ERRORS.has(result.error ?? "") ? result.error! : "send_failed") : null;
      update.run(result.status, error, result.id, jobId);
    }
    if (finished) {
      const { pending } = db
        .prepare("SELECT count(*) AS pending FROM send_job_recipients WHERE job_id = ? AND status = 'pending'")
        .get(jobId) as { pending: number };
      db.prepare("UPDATE send_jobs SET status = ? WHERE id = ? AND status != 'canceled'").run(pending === 0 ? "done" : "queued", jobId);
    }
  });
  return true;
}

/**
 * The PC program forgets its last results when a new send starts. Called before every send: whatever it still knows
 * about a job that is not finished here is stored first. False when the PC program did not answer.
 */
export async function keepLastResults(userId: number): Promise<boolean> {
  const last = await getSendResult().catch(() => null);
  if (!last) return false;
  if (last.job_id !== null && last.state !== "running" && db.prepare("SELECT 1 FROM send_jobs WHERE id = ? AND status IN ('queued', 'sending')").get(last.job_id)) {
    // Per person only. Not "finished": the same job may be on its way to the PC program again right now, and back in
    // the queue it could be sent twice.
    saveSendResults(userId, last.job_id, last.results, false);
    db.prepare("UPDATE send_jobs SET status = 'done' WHERE id = ? AND NOT EXISTS (SELECT 1 FROM send_job_recipients WHERE job_id = send_jobs.id AND status = 'pending')").run(last.job_id);
  }
  return true;
}

/**
 * A job left "sending" that nobody is following. If the PC program still has its results they are stored; otherwise
 * the people without one may or may not have got the message, so they are closed as unknown and not sent again.
 */
export async function closeLostJob(userId: number, jobId: number): Promise<"recorded" | "unknown" | "running" | "offline"> {
  const last = await getSendResult().catch(() => null);
  if (!last) return "offline"; // it may still be sending
  if (last.job_id === jobId) {
    if (last.state === "running") return "running";
    saveSendResults(userId, jobId, last.results, true);
    return "recorded";
  }
  markUnknown(userId, jobId);
  return "unknown";
}

/** Closes the people without a result as "보냈는지 알 수 없음"; returns how many. */
export function markUnknown(userId: number, jobId: number): number {
  const left = db.prepare("SELECT id FROM send_job_recipients WHERE job_id = ? AND status = 'pending'").all(jobId) as { id: number }[];
  saveSendResults(userId, jobId, left.map(({ id }) => ({ id, status: "failed" as const, error: "unknown_result" })), true);
  return left.length;
}
