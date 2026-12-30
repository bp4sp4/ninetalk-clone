import "server-only";
import { createHash } from "node:crypto";
// The office (한평생오피스) tells this PC which students belong to the owner of its license token. The office gets
// them from the SD site every 10 minutes (docs/office-license-spec.md). The desktop app passes the address, the token
// and this PC's id in the environment; nobody types an id or password here.
import { parseLeads, type LeadList } from "./leads";
import { parseSnapshot, type Snapshot } from "./sd/types";
import type { Reason } from "./today";

const TIMEOUT_MS = 30_000;
/** The office may ask the AI twice. */
const DRAFT_TIMEOUT_MS = 60_000;
const URL_ = process.env.NINETALK_OFFICE_STUDENTS_URL ?? "";
const TOKEN = process.env.NINETALK_OFFICE_TOKEN ?? "";
const DEVICE = process.env.NINETALK_OFFICE_DEVICE ?? "";

export const OFFICE_ORIGIN = URL_ ? new URL(URL_).origin : "";

/** Tells one token from another without keeping it: a list fetched with another token is another person's. */
export const TOKEN_MARK = createHash("sha256").update(`${URL_} ${TOKEN}`).digest("hex").slice(0, 16);

export class OfficeError extends Error {
  /** "none": the office says this person has no students to show, so an older list must not be used either. */
  constructor(
    message: string,
    readonly kind: "none" | "other" = "other",
  ) {
    super(message);
  }
}

type Answer = { ok?: unknown; error?: unknown; message?: unknown; text?: unknown };

/** Asks the office as the token's owner; data is null when the answer is not the office's own. */
async function ask(url: string, extra: object, timeout: number, late = "오피스에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요."): Promise<{ status: number; body: string; data: Answer | null; message: string }> {
  if (!URL_ || !TOKEN || !DEVICE) throw new OfficeError("사용 허가 토큰이 없어 오피스에 물어볼 수 없습니다. 앱을 다시 실행해 주세요.");
  let res: Response;
  let body: string;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...extra, token: TOKEN, deviceId: DEVICE }),
      redirect: "error", // the token must not travel on to another address
      cache: "no-store",
      signal: AbortSignal.timeout(timeout),
    });
    body = await res.text();
  } catch (error) {
    throw new OfficeError(error instanceof DOMException && error.name === "TimeoutError" ? late : "오피스에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.");
  }
  let data: Answer | null = null;
  try {
    data = JSON.parse(body);
  } catch {
    // not the office's own answer
  }
  return { status: res.status, body, data, message: typeof data?.message === "string" ? data.message.trim().slice(0, 300) : "" };
}

/** The students of the token's owner; throws OfficeError with a message for the user. */
export async function fetchStudents(): Promise<{ snapshot: Snapshot; body: string }> {
  const { status, body, data, message } = await ask(URL_, {}, TIMEOUT_MS);
  // The license check (desktop/license) locks the app for this too; until then the students are not used any more.
  if (status === 403 && data) throw new OfficeError(message || "사용 허가가 확인되지 않습니다.", "none");
  if (status === 200 && data?.ok === false) throw new OfficeError(message || "보여 줄 학생이 아직 없습니다.", "none");
  // An office without this feature answers 401 (its login guard), or 404.
  if ([401, 404, 405].includes(status)) throw new OfficeError("오피스에 학생 연동이 아직 없습니다. 관리자에게 문의해 주세요.");
  if (status !== 200 || !data) throw new OfficeError(`오피스가 알 수 없는 답을 보냈습니다 (${status}).`);
  const snapshot = parseSnapshot(data);
  if (!snapshot) throw new OfficeError("오피스가 보낸 학생 정보의 형식이 맞지 않습니다.");
  return { snapshot, body };
}

/** The people the token's owner looks after in the office's 영업팀 workspace; throws OfficeError with a message for the user. */
export async function fetchLeads(): Promise<{ list: LeadList; body: string }> {
  const { status, body, data, message } = await ask(URL_ && new URL("leads", URL_).href, {}, TIMEOUT_MS);
  if (status === 403 && data) throw new OfficeError(message || "사용 허가가 확인되지 않습니다.", "none");
  if ([401, 404, 405].includes(status)) throw new OfficeError("오피스에 ‘내 담당’ 연동이 아직 없습니다. 오피스가 업데이트되면 여기에 보입니다.");
  if (status !== 200 || !data) throw new OfficeError((data && message) || `오피스가 알 수 없는 답을 보냈습니다 (${status}).`);
  const list = parseLeads(data);
  if (!list) throw new OfficeError("오피스가 보낸 담당 목록의 형식이 맞지 않습니다.");
  return { list, body };
}

/**
 * Leaves a memo on these people in the office and moves the day to get in touch; "" leaves either as it is. rows: ids from fetchLeads.
 * The office takes only the owner's own people, and nobody when one of them is not.
 */
export async function sendMemo(rows: string[], content: string, contactDate: string): Promise<{ count: number; scheduled: number }> {
  const late = "오피스의 답이 늦어 저장됐는지 알 수 없습니다. 다시 누르기 전에 오피스에서 메모를 확인해 주세요.";
  const { status, data, message } = await ask(URL_ && new URL("memo", URL_).href, { rows, content, contactDate }, TIMEOUT_MS, late);
  const { count, scheduled } = (data ?? {}) as { count?: unknown; scheduled?: unknown };
  if (status === 200 && data?.ok === true && typeof count === "number" && typeof scheduled === "number") return { count, scheduled };
  if ([401, 404, 405].includes(status)) throw new OfficeError("오피스에 메모 저장이 아직 없습니다. 오피스가 업데이트되면 쓸 수 있습니다.");
  throw new OfficeError((data && message) || `오피스가 알 수 없는 답을 보냈습니다 (${status}). 저장됐는지 오피스에서 확인해 주세요.`);
}

export const WISHES = ["new", "again", "shorter", "softer"] as const;
export type Wish = (typeof WISHES)[number];

/** A text with tokens such as {이름}, written by the office's AI. Nothing about any student is sent: only why they are written to. */
export async function fetchDraft(reason: Reason, wish: Wish, current: string): Promise<string> {
  const { status, data, message } = await ask(URL_ && new URL("draft", URL_).href, { reason, wish, current }, DRAFT_TIMEOUT_MS, "AI 답이 늦어지고 있습니다. 잠시 뒤 다시 눌러 주세요.");
  if (status === 200 && data?.ok === true && typeof data.text === "string" && data.text.trim()) return data.text.trim();
  if ([401, 404, 405].includes(status)) throw new OfficeError("오피스에 AI 문구 쓰기가 아직 없습니다. 관리자에게 문의해 주세요.");
  throw new OfficeError((data && message) || "AI가 지금 답하지 않습니다. 잠시 뒤 다시 눌러 주세요.");
}
