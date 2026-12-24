// Whether the PC program can take a send now: asked before a request is made, so none is left behind that cannot go out.
import { DAEMON_STATE_LABELS, KAKAO_BLOCKING_STATES, type DaemonStatus } from "./daemon.ts";
import type { JobSummary } from "./data";

/** What a send takes besides plain text. multi: several messages, many files, or somebody looked up by the student's name. */
export type Needs = { photos: boolean; files: boolean; multi: boolean };
export type Support = { images: boolean; files: boolean; multi: boolean };

export const needsOf = (job: Pick<JobSummary, "fileCount" | "documentCount" | "multi">): Needs => ({ photos: job.fileCount > job.documentCount, files: job.documentCount > 0, multi: job.multi });
export const supportOf = (status: DaemonStatus): Support => ({ images: status.images === true, files: status.files === true, multi: status.multi === true });

/** Why this PC program cannot send it, or null. */
export function unsupportedReason(needs: Needs, support: Support): string | null {
  if (needs.multi && !support.multi) return "이 PC 프로그램은 메시지 여러 개, 사진·파일 6개 이상, 카톡 이름 없는 학생에게는 보낼 수 없습니다. 앱을 새 버전으로 업데이트해 주세요.";
  if (needs.files && !support.files) return "이 PC 프로그램은 파일을 보낼 수 없습니다. PC 프로그램(한평생톡)을 최신 버전으로 업데이트해 주세요.";
  if (needs.photos && !support.images) return "이 PC 프로그램은 사진을 보낼 수 없습니다. 앱을 새 버전으로 업데이트해 주세요.";
  return null;
}

/** Why a send cannot start now, or null. status null: the PC program did not answer. */
export function sendProblem(status: DaemonStatus | null, needs: Needs): string | null {
  if (status === null) return "PC 프로그램이 켜져 있지 않습니다. 한평생톡을 껐다가 다시 켜 주세요.";
  if (status.status !== "Ready") {
    const label = DAEMON_STATE_LABELS[status.status] ?? status.status;
    return KAKAO_BLOCKING_STATES.has(status.status) ? `카카오톡이 준비되지 않았습니다: ${label}` : `PC 프로그램이 다른 작업 중입니다: ${label}`;
  }
  return unsupportedReason(needs, supportOf(status));
}

/** Which KakaoTalk a send goes out from, when that is not obvious; "" otherwise. */
export function accountNote(status: Pick<DaemonStatus, "kakao_account"> | null): string {
  if (status?.kakao_account === "sandboxed") return "샌드박스 안에 켜진 카카오톡 계정으로 나갑니다.";
  if (status?.kakao_account === "plain_of_several") return "카카오톡이 여러 개 켜져 있습니다. 샌드박스 밖의 기본 카카오톡 계정으로 나갑니다.";
  return "";
}
