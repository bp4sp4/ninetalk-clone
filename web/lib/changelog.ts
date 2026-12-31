// What changed in each version, for the people who use the app: 「바뀐 점」 after an update, and 업데이트 이력. Newest first.
// Every release needs an entry (tests/changelog.test.mts). No names of students, customers or staff: this file is public.
import { compareVersions } from "./update.ts";

export type Change = { version: string; date: string; points: string[] };

export const CHANGELOG: readonly Change[] = [
  {
    version: "0.1.34",
    date: "2026-12-31",
    points: [
      "카톡 이름이 ‘당근 홍길동 5678’처럼 유입 경로로 시작해도 오피스 담당과 자동으로 연결돼요.",
      "이런 친구에게 보낼 때 {이름} 자리에 ‘당근’이 빠지고 이름만 들어가요.",
      "‘카톡에서 찾기’에서 이름이 조금 다른 친구가 나오면, 말없이 넘기지 않고 누구인지 보여줘요.",
    ],
  },
  {
    version: "0.1.33",
    date: "2026-12-30",
    points: ["카카오톡 검색 결과가 늦게 뜨는 PC에서도 ‘카톡에서 찾기’가 친구를 놓치지 않게 했어요."],
  },
  {
    version: "0.1.32",
    date: "2026-12-30",
    points: [
      "오피스에서 ‘한평생톡으로 보내기’를 누르면 그 사람이 골라진 채로 열려요. 확인하고 보내면 돼요.",
      "학생 카톡에 ‘부재중’ 칸이 생겼어요. 오피스 메모에서 부재중 1·2·3차를 고른 사람이 차수별로 모여요.",
      "오피스에 저장된 부재 1·2·3차 문구를 바로 불러와요. 이름과 담당자는 저절로 채워지고, ‘당근 통해서’처럼 문의한 곳도 들어가요.",
      "오피스 화면에서 여러 명에게 메모와 다음 연락 예정일을 한 번에 남길 수 있어요. 오피스에도 똑같이 보여요.",
      "새 친구 찾기는 카톡 목록 아래부터 읽어서 더 빨리 끝나요.",
    ],
  },
  {
    version: "0.1.31",
    date: "2026-12-24",
    points: [
      "필터에서 여러 개를 함께 고를 수 있어요.",
      "‘내 문구’에 사진·파일도 함께 저장돼요. 불러오면 다시 붙어요.",
      "이름이 달라 실패한 사람은 발송 내역에서 바로 이름을 고칠 수 있어요.",
      "학생과 카톡 친구를 따로 나누고, 긴 이름이 잘리지 않게 했어요.",
      "멈춘 발송은 ‘이어서 보내기’로 남은 사람에게만 보내요.",
      "오늘과 내일 자동으로 나갈 카톡을 미리 볼 수 있어요.",
      "친구 추가 버튼을 ‘새 친구 추가’ 하나로 모았어요.",
      "업데이트하면 바뀐 점을 알려 드려요. 지난 것은 왼쪽 아래 ‘업데이트 이력’에 있어요.",
    ],
  },
  {
    version: "0.1.30",
    date: "2026-12-23",
    points: [
      "오피스 화면이 생겼어요. 내 담당을 카톡 친구와 연결하고 바로 카톡을 쓸 수 있어요. 이름과 번호가 같으면 저절로 연결돼요.",
      "카톡에 새로 생긴 친구를 찾아 넣을 수 있고, 이름으로 한 명만 찾아 추가할 수도 있어요.",
      "그룹 안에 소그룹을 만들 수 있어요.",
      "화면마다 ‘뒤로’ 버튼이 생겼어요.",
    ],
  },
  {
    version: "0.1.29",
    date: "2026-12-22",
    points: ["사진 여러 장을 한 묶음으로 보내요.", "사진과 파일을 보내는 순서를 바꿀 수 있어요.", "친구를 추가하고 바로 카톡을 쓸 수 있어요."],
  },
  { version: "0.1.28", date: "2026-12-21", points: ["다른 사람을 검색하거나 필터·그룹을 바꿔도 골라 둔 사람이 그대로 남아요."] },
  { version: "0.1.27", date: "2026-12-21", points: ["중단을 누르면 보내던 메시지까지만 보내고 멈춰요.", "다 보낸 뒤에도 카카오톡 창이 꺼지지 않아요."] },
  {
    version: "0.1.26",
    date: "2026-12-21",
    points: ["메시지 여러 개를 이어서 보낼 수 있어요.", "보내기 전에 한 명씩 살펴보고 고칠 수 있어요.", "카톡 이름을 넣지 않은 학생에게도 이름으로 찾아 보내요.", "프로그램 안에서 바로 업데이트할 수 있어요."],
  },
  { version: "0.1.25", date: "2026-12-21", points: ["발송 내역에 메모, 자세히 보기, 다시 보내기가 생겼어요.", "자주 쓰는 문구를 저장할 수 있어요."] },
  { version: "0.1.24", date: "2026-12-21", points: ["가망·그룹 화면이 생겼어요. 그룹으로 묶고 메모하고, 그룹 전체에게 카톡을 쓸 수 있어요."] },
  { version: "0.1.23", date: "2026-12-21", points: ["새 버전이 나오면 화면에서 알려 드려요."] },
  { version: "0.1.22", date: "2026-12-18", points: ["올케어반을 SD 정보로 저절로 구분해요.", "과목마다 시험 주차와 날짜, 듣지 않은 주차를 보여 드려요."] },
  { version: "0.1.21", date: "2026-12-18", points: ["카카오톡 검색 결과를 더 정확히 읽어요."] },
  { version: "0.1.20", date: "2026-12-18", points: ["검색 결과가 늦게 뜨는 친구도 찾아요.", "이미 넣은 친구는 다시 확인하지 않아 불러오기가 빨라졌어요."] },
  { version: "0.1.19", date: "2026-12-17", points: ["새 카카오톡에서도 사진과 파일을 보낼 수 있어요."] },
  { version: "0.1.18", date: "2026-12-17", points: ["새 카카오톡을 지원해요. 친구를 불러오고 글을 보낼 수 있어요.", "학생이 아닌 카톡 친구에게도 보낼 수 있어요."] },
  { version: "0.1.17", date: "2026-12-17", points: ["친구를 불러올 때 직접 뺀 사람이 다시 선택되지 않아요."] },
  { version: "0.1.16", date: "2026-12-17", points: ["친구가 많아도 더 빨리 읽어요.", "결제하지 않은 친구도 검색해서 넣을 수 있어요."] },
  { version: "0.1.15", date: "2026-12-17", points: ["친구를 불러올 때 결제한 학생만 골라 보여 드려요."] },
  { version: "0.1.14", date: "2026-12-16", points: ["오늘 챙길 학생을 알려 드려요.", "AI로 문구를 쓸 수 있어요.", "진도 0% 안내가 생겼어요."] },
  { version: "0.1.13", date: "2026-12-16", points: ["내 담당 학생에게 직접 보내거나, 정한 날에 자동으로 보낼 수 있어요."] },
  { version: "0.1.12", date: "2026-12-15", points: ["카카오톡이 여러 개 켜져 있어도 찾아서 보내요."] },
  { version: "0.1.11", date: "2026-11-25", points: ["오피스에서 받은 사용 코드로 시작해요."] },
  { version: "0.1.10", date: "2026-11-25", points: ["맥에서도 파일을 보낼 수 있어요."] },
  { version: "0.1.9", date: "2026-11-24", points: ["글·사진과 함께 PDF, 한글, 엑셀 같은 파일도 보낼 수 있어요."] },
  { version: "0.1.0", date: "2026-10-19", points: ["첫 버전이에요."] },
];

/** What to tell somebody who last used `seen` and now has `current`. seen null: used before this was kept, so only the current one. */
export function changesSince(seen: string | null, current: string, all: readonly Change[] = CHANGELOG): Change[] {
  if (seen === null) return all.filter((change) => change.version === current);
  return all.filter((change) => compareVersions(change.version, seen) > 0 && compareVersions(change.version, current) <= 0);
}
