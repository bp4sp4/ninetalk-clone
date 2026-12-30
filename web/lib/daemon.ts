// Browser-side client for the local PC program. Contract: ../../DAEMON_API.md

export const DAEMON_URL = process.env.NEXT_PUBLIC_DAEMON_URL ?? "http://localhost:47301";

/**
 * NoAccessibility: Mac only, the PC program has not been allowed to use Accessibility (System Settings).
 * DaemonBroken: Mac only, the PC program's KakaoTalk helper is missing.
 * NewKakaoNoFiles: only as a refusal of POST /send: the new KakaoTalk (KakaoTalkUI.exe) is open, and PC programs 0.1.14 and 0.1.15 cannot send photos or files through it.
 * NewKakaoNoSend: the same from PC program 0.1.13, which could not send through it at all.
 * MultipleKakao: two or more KakaoTalk accounts are open (one may be locked); sending could go out from the wrong account, so nothing runs.
 */
export type DaemonState =
  | "Ready"
  | "GetKaoFriends"
  | "SendMessage"
  | "FinishingSend"
  | "NotRunning"
  | "LoggedOut"
  | "Locked"
  | "NoAccessibility"
  | "DaemonBroken"
  | "MultipleKakao"
  | "NewKakaoNoFiles"
  | "NewKakaoNoSend"
  | "ShuttingDown";

export type DaemonStatus = {
  status: DaemonState | string;
  version?: string;
  current_sync_cnt?: number;
  /** While reading friends: names looked up in KakaoTalk's search so far; null until the list itself is read. */
  current_check_cnt?: number | null;
  /** While sending: recipients handled so far. */
  current_sent_order?: number;
  /** True when this PC program can send images (Mac and Windows PC programs from 0.1.1). */
  images?: boolean;
  /** True when this PC program can send other files ("files" in POST /send; the Windows one from 0.1.6). */
  files?: boolean;
  /** True when it takes several messages per person ("texts"), any number of photos and files, and "by_name" (from 0.1.19). */
  multi?: boolean;
  /**
   * Windows, when more than one KakaoTalk may be involved: "sandboxed" = the only one running is in a sandbox and is
   * used; "plain_of_several" = the normal one is used and another, in a sandbox, is not. null otherwise.
   */
  kakao_account?: "sandboxed" | "plain_of_several" | string | null;
  /** Why the last sync failed; the daemon returns to Ready either way. */
  last_error?: string | null;
};

export type SyncMode = "Start-all" | "Start-search" | "Stop";

export type KakaoFriendList = {
  /** ocr_uncertain: read off the screen with a doubt and not found by KakaoTalk's search either. */
  friend_list: { name: string; ocr_uncertain?: boolean }[];
  duplicate_friend_list?: string[];
  /** "친구 N" from KakaoTalk's friend tab header; null when unknown or the read did not finish. */
  kakao_friend_count?: number | null;
  /** Windows, reading from the bottom: the same number while the list is still being read. */
  shown_count?: number | null;
  /** Friend rows whose name could not be read (left out of friend_list). */
  unreadable_count?: number;
  /** Windows: names not looked up in KakaoTalk's search, because that was stopped or could not be done. */
  unchecked_count?: number;
  /** Windows: false when the good text recognizer did not start, so names were read with a poor one. */
  ocr_precise?: boolean;
};

/** States where KakaoTalk (or the PC program's permissions) must be fixed before reading or sending. */
export const KAKAO_BLOCKING_STATES = new Set(["NotRunning", "LoggedOut", "Locked", "NoAccessibility", "DaemonBroken", "MultipleKakao"]);

export const DAEMON_STATE_LABELS: Record<string, string> = {
  Ready: "대기 중",
  GetKaoFriends: "친구 불러오는 중",
  SendMessage: "발송 중",
  // Everybody has a result; the chats stay open until their photos and files are uploaded. Usually a minute or two.
  FinishingSend: "방금 보낸 사진·파일이 올라가는 중 (보통 1~2분, 큰 파일은 더 걸림)",
  NotRunning: "카카오톡 꺼짐",
  LoggedOut: "카카오톡 로그아웃",
  Locked: "카카오톡 잠금",
  NoAccessibility: "손쉬운 사용 권한 필요",
  DaemonBroken: "PC 프로그램 설치 문제 (다시 설치 필요)",
  MultipleKakao: "카카오톡이 여러 개 켜져 있음 (보낼 계정 하나만 남기고 꺼 주세요)",
  NewKakaoNoFiles: "이 버전의 PC 프로그램은 새 카카오톡으로 사진·파일을 보낼 수 없습니다. PC 프로그램을 최신 버전으로 업데이트해 주세요",
  NewKakaoNoSend: "새 카카오톡으로는 아직 보낼 수 없습니다. PC 프로그램을 최신 버전으로 업데이트해 주세요",
  ShuttingDown: "PC 프로그램 종료 중",
};

/** POST /send refusals (DAEMON_API.md), worded for the user. */
const BAD_REQUEST_LABELS: Record<string, string> = {
  images_not_supported: "이 PC 프로그램은 사진을 보낼 수 없습니다. 앱을 새 버전으로 업데이트해 주세요.",
  files_not_supported: "이 PC 프로그램은 파일을 보낼 수 없습니다. PC 프로그램(한평생톡)을 최신 버전으로 업데이트해 주세요.",
  "file too large or empty": "파일이 너무 크거나 비어 있습니다 (하나에 50MB까지).",
  "file name not allowed": "보낼 수 없는 파일 이름이나 형식입니다(실행 파일 등).",
  "at most 5 attachments": "이 PC 프로그램은 사진·파일을 5개까지만 보낼 수 있습니다. 앱을 새 버전으로 업데이트해 주세요.",
  "unsupported image type": "PC 프로그램이 보낼 수 없는 사진 형식입니다. PNG·JPG·GIF 로 바꿔 주세요.",
  "not a valid image": "사진 파일이 손상되었거나 열 수 없습니다.",
  "image too large or empty": "사진이 너무 크거나 비어 있습니다 (장당 10MB까지).",
  "at most 5 images": "이 PC 프로그램은 사진을 5장까지만 보낼 수 있습니다. 앱을 새 버전으로 업데이트해 주세요.",
  "too many texts": "한 사람에게 이어 보내는 메시지가 너무 많습니다.",
  "text or images required": "보낼 문구나 사진이 없습니다.",
};

/** A refusal or error answered by the PC program itself; its message is written for the user. */
export class DaemonError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
  /** It certainly did not take the request (a 5xx may have come after it started). */
  get refused() {
    return this.status >= 400 && this.status < 500;
  }
}

async function call<T>(path: string, init?: RequestInit, timeoutMs = 4000): Promise<T> {
  const res = await fetch(`${DAEMON_URL}${path}`, {
    ...init,
    cache: "no-store",
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 409) {
    // Busy or not ready: the body says which state, so say that instead of a bare status code.
    const body = (await res.json().catch(() => null)) as { status?: string } | null;
    const state = body?.status;
    if (state) throw new DaemonError(`PC 프로그램이 지금 받을 수 없습니다: ${DAEMON_STATE_LABELS[state] ?? state}`, res.status);
  }
  if (res.status === 400) {
    // A refused request (mostly images the PC program cannot send): say why instead of a bare 400.
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    const label = body?.error ? BAD_REQUEST_LABELS[body.error] : undefined;
    if (label) throw new DaemonError(label, res.status);
  }
  if (!res.ok) throw new DaemonError(`PC 프로그램 응답 오류 (${res.status})`, res.status);
  return (await res.json()) as T;
}

export const getDaemonStatus = () => call<DaemonStatus>("/status", undefined, 3000);

/** moreThan: with more friends than this now, the end of the list is read first (Windows; others read it all as ever).
 * known: names already registered; the Windows PC program (0.1.17+) does not look them up in KakaoTalk's search again. */
export const startFriendSync = (mode: Exclude<SyncMode, "Stop">, keyword?: string, known?: string[], moreThan?: number) =>
  call<{ ok: boolean }>("/friends/synchronize", { method: "POST", body: JSON.stringify({ mode, option: keyword, known, moreThan }) });

/** Looks people up in KakaoTalk's friend search, each by several texts until one finds somebody; getSyncedFriends() then has them. 400: cannot (Mac). */
export const findFriends = (texts: string[][], known: string[]) => call<{ ok: boolean }>("/friends/synchronize", { method: "POST", body: JSON.stringify({ mode: "Find", texts, known }) });

export const stopFriendSync = () =>
  call<{ ok: boolean }>("/friends/synchronize", { method: "POST", body: JSON.stringify({ mode: "Stop" }) });

export const getSyncedFriends = () => call<KakaoFriendList>("/friends", undefined, 10000);

export type SendRunState = "running" | "done" | "stopped" | "failed";

export type SendResult = {
  job_id: number | null;
  state: SendRunState;
  // detail: the Mac PC program's fixed cause code for a failure (e.g. focus_failed:front); not shown or stored.
  results: { id: number; status: "sent" | "failed"; error?: string; detail?: string }[];
};

export const SEND_ERROR_LABELS: Record<string, string> = {
  not_found: "카카오톡 친구에서 찾지 못함",
  duplicate_name: "같은 이름 친구가 여러 명이거나, 한 명인지 확인하지 못함",
  room_mismatch: "채팅방 이름이 달라 보내지 않음",
  send_failed: "전송 실패",
  kakao_not_ready: "카카오톡 준비 안 됨",
  input_not_empty: "채팅방 입력창에 쓰던 글이 있어 보내지 않음",
  partial_sent: "일부만 보냄 (문구·사진·파일 중 일부) — 채팅방에서 확인하세요",
  unknown_result: "보냈는지 알 수 없음 (PC 프로그램이 중간에 멈춤) — 채팅방에서 확인하세요",
  dry_run: "시험 실행(dry-run)이라 실제로 보내지 않음",
};

/** Starts sending; the payload comes from the getSendPayload server action. */
export const startSend = (payload: unknown) =>
  call<{ ok: boolean }>("/send", { method: "POST", body: JSON.stringify(payload) }, 120_000); // up to 100MB of files are read and written first

export const getSendResult = () => call<SendResult>("/send/result");

/**
 * Failures after which the person may still have got something: never sent again without a look at the chat.
 * send_failed too: the Windows PC program also says it when the send button was pressed but stayed active for 5 s.
 */
export const MAYBE_SENT = new Set(["send_failed", "partial_sent", "unknown_result"]);
/** Of a request that is over: nothing went out to this person (still pending: it was canceled before their turn). */
export const certainlyNot = ({ status, error }: { status: string; error: string | null }) => status === "pending" || (status === "failed" && !MAYBE_SENT.has(error ?? ""));
/** Failures that a wrong name here explains: KakaoTalk has nobody, or somebody else, under it. */
export const NAME_ERRORS = new Set(["not_found", "room_mismatch", "duplicate_name"]);
/** How the title of an automatic notice's request begins. */
export const AUTO_TITLE = "[자동]";

export const stopSend = () => call<{ ok: boolean }>("/send/stop", { method: "POST", body: "{}" });
