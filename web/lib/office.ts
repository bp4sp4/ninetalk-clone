import "server-only";
import { createHash } from "node:crypto";
// The office (한평생오피스) tells this PC which students belong to the owner of its license token. The office gets
// them from the SD site every 10 minutes (docs/office-license-spec.md). The desktop app passes the address, the token
// and this PC's id in the environment; nobody types an id or password here.
import { parseSnapshot, type Snapshot } from "./sd/types";

const TIMEOUT_MS = 30_000;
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

/** The students of the token's owner; throws OfficeError with a message for the user. */
export async function fetchStudents(): Promise<{ snapshot: Snapshot; body: string }> {
  if (!URL_ || !TOKEN || !DEVICE) throw new OfficeError("사용 허가 토큰이 없어 학생을 불러올 수 없습니다. 앱을 다시 실행해 주세요.");
  let res: Response;
  let body: string;
  try {
    res = await fetch(URL_, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: TOKEN, deviceId: DEVICE }),
      redirect: "error", // the token must not travel on to another address
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    body = await res.text();
  } catch {
    throw new OfficeError("오피스에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.");
  }
  let data: { ok?: unknown; error?: unknown; message?: unknown } | null = null;
  try {
    data = JSON.parse(body);
  } catch {
    // not the office's own answer; handled below
  }
  const message = typeof data?.message === "string" ? data.message.trim().slice(0, 300) : "";
  // The license check (desktop/license) locks the app for this too; until then the students are not used any more.
  if (res.status === 403 && data) throw new OfficeError(message || "사용 허가가 확인되지 않습니다.", "none");
  if (res.status === 200 && data?.ok === false) throw new OfficeError(message || "보여 줄 학생이 아직 없습니다.", "none");
  // An office without this feature answers 401 (its login guard), or 404.
  if ([401, 404, 405].includes(res.status)) throw new OfficeError("오피스에 학생 연동이 아직 없습니다. 관리자에게 문의해 주세요.");
  if (res.status !== 200 || !data) throw new OfficeError(`오피스가 알 수 없는 답을 보냈습니다 (${res.status}).`);
  const snapshot = parseSnapshot(data);
  if (!snapshot) throw new OfficeError("오피스가 보낸 학생 정보의 형식이 맞지 않습니다.");
  return { snapshot, body };
}
