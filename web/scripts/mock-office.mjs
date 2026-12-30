// Fake office (POST /api/hanpyeongtok/students, /leads, /memo, /license and /draft) for testing without the real one. Usage: npm run mock-office
// Then start the web app with NINETALK_OFFICE_STUDENTS_URL=http://localhost:47380/api/hanpyeongtok/students and
// NINETALK_OFFICE_TOKEN, NINETALK_OFFICE_DEVICE (see web/lib/office.ts).
// Dates are relative to today, so every automatic notice has somebody to go to today.
// Tokens: hpt_staff1 (the cases below), hpt_staff2 (other students), hpt_waiting (not synced yet), others are refused.
import { createServer } from "node:http";

const PORT = Number(process.env.MOCK_OFFICE_PORT ?? 47380);
const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const day = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return iso(d);
};

const semesters = [
  { id: 1, name: "테스트 1차(오늘 개강)", start: day(0), end: day(104), midStart: `${day(49)} 10:00:00`, midEnd: `${day(55)} 23:59:59`, finalStart: `${day(98)} 10:00:00`, finalEnd: `${day(104)} 23:59:59` },
  { id: 2, name: "테스트 2차(내일 중간고사)", start: day(-48), end: day(56), midStart: `${day(1)} 18:00:00`, midEnd: `${day(5)} 17:00:00`, finalStart: `${day(50)} 10:00:00`, finalEnd: `${day(56)} 23:59:59` },
  { id: 3, name: "테스트 3차(오늘 중간고사 마감)", start: day(-53), end: day(51), midStart: `${day(-4)} 18:00:00`, midEnd: `${day(0)} 17:00:00`, finalStart: null, finalEnd: null },
  { id: 4, name: "테스트 4차(1주차 7일째)", start: day(-7), end: day(97), midStart: `${day(42)} 10:00:00`, midEnd: `${day(48)} 23:59:59`, finalStart: `${day(91)} 10:00:00`, finalEnd: `${day(97)} 23:59:59` },
  { id: 5, name: "테스트 5차(오늘 종강)", start: day(-104), end: day(0), midStart: `${day(-55)} 10:00:00`, midEnd: `${day(-49)} 23:59:59`, finalStart: `${day(-6)} 10:00:00`, finalEnd: `${day(0)} 23:59:59` },
  { id: 6, name: "테스트 6차(4주 전 개강)", start: day(-28), end: day(76), midStart: `${day(21)} 10:00:00`, midEnd: `${day(27)} 23:59:59`, finalStart: `${day(70)} 10:00:00`, finalEnd: `${day(76)} 23:59:59` },
  { id: 7, name: "테스트 7차(오늘 1주차 마감)", start: day(-13), end: day(91), midStart: `${day(36)} 10:00:00`, midEnd: `${day(42)} 23:59:59`, finalStart: `${day(85)} 10:00:00`, finalEnd: `${day(91)} 23:59:59` },
  { id: 8, name: "테스트 8차(8일 뒤 개강)", start: day(8), end: day(112), midStart: `${day(57)} 10:00:00`, midEnd: `${day(63)} 23:59:59`, finalStart: `${day(106)} 10:00:00`, finalEnd: `${day(112)} 23:59:59` },
];
const weeks = semesters.flatMap((s, index) => {
  const first = { 0: 0, 1: -48, 2: -53, 3: -7, 4: -104, 5: -28, 6: -13, 7: 8 }[index];
  return Array.from({ length: 15 }, (_, i) => [s.id, i + 1, day(first + i * 7), day(first + i * 7 + 13), i === 7 || i === 14 ? 1 : 0]);
});

const course = (id, studentId, name, semester, lecture, extra = {}) => ({
  id, studentId, loginId: `test${studentId}`, name, semester, lecture, progress: 10 + (id * 7) % 80, status: "004002", statusName: "학습중", mid: "074001", final: "074001",
  veteran: studentId % 5 === 0, // 보훈특별반: 최미응, 한세번
  ...extra,
});
const STUDENTS = {
  staff1: [
    course(1, 101, "김민준", 1, "사회복지학개론"), // two KakaoTalk friends have this name in mock-daemon
    course(2, 102, "홍길동", 1, "사회복지학개론"),
    course(3, 102, "홍길동", 1, "아동복지론"),
    course(4, 103, "이예시", 2, "심리학개론"),
    course(5, 104, "박응시", 2, "심리학개론", { mid: "074003" }), // took it: no exam notices
    course(6, 105, "최미응", 3, "가족복지론"),
    course(7, 106, "정출석", 4, "노인복지론"), // attended week 1
    course(8, 107, "강미달", 4, "노인복지론", { progress: 0 }), // nothing done a week after the start
    course(9, 108, "조종강", 5, "정신건강론", { mid: "074004", final: "074004" }),
    course(10, 109, "윤취소", 1, "사회복지학개론", { status: "004005", statusName: "취소" }),
    course(11, 110, "한세번", 6, "사회문제론", { progress: 0 }), // three closed weeks missed
    course(12, 111, "오마감", 7, "가족복지론", { progress: 6.7 }), // week 1 closes today
    course(13, 111, "오마감", 7, "아동복지론", { progress: 6.7 }), // attended
    course(14, 112, "신개강", 8, "사회복지학개론", { status: "004001", statusName: "수강대기", progress: 0 }),
  ],
  staff2: [course(20, 201, "타담당학생", 1, "사회복지학개론")],
};
// Everybody who paid, with the last four digits of the phone: the students above and one who is not in a class now.
const payersOf = (staff) => [...new Map(STUDENTS[staff].map((c) => [c.studentId, [c.studentId, c.name, String(900 + c.studentId)]])).values(), [staff === "staff1" ? 190 : 290, "옛학생", ""]];
const attended = [[7, 1], [12, 2], [13, 1]];

/** The 영업팀 workspace's "내 담당". The friends are those of mock-daemon. */
const lead = (name, last4, rows, agreed = true, mid4 = "") => ({ name, last4, mid4, agreed, rows: rows.map(([id, kind, status, next = null, round = 0, via]) => ({ id, kind, status, next, ...(round && { absent: { round, on: day(1 - round) } }), ...(via && { via }) })) });
const LEADS = {
  staff1: [
    lead("홍길동", "1234", [["h1", "hakjeom", "상담완료-높음", day(0), 1, "당근"], ["c1", "cert", "결제대기"]]),
    lead("김민준", "5678", [["h2", "hakjeom", "상담대기", day(2)]]), // two friends have this name
    lead("이서연", "", [["p1", "nationwide", "상담중", null, 2]]),
    lead("박가망", "4321", [["h3", "hakjeom", "부재중/추후통화", day(-1), 1]], false),
    lead("최없음", "9999", [["h4", "hakjeom", "상담완료-중간"]], false),
    lead("새친구", "8888", [["h5", "hakjeom", "상담대기"]], true, "7777"), // POST /mock/friends to mock-daemon: "새친구7777/당근/고졸"
    // MOCK_OFFICE_PEOPLE=1400: a real staff member's list, saved in KakaoTalk with the middle number.
    ...Array.from({ length: Number(process.env.MOCK_OFFICE_PEOPLE ?? 0) }, (_, i) => lead(`${"김이박최정강조윤장임"[i % 10]}${"가나다라마바사아자차카타파하"[i % 14]}${"가나다라마바사아자차카타파하"[Math.floor(i / 14) % 14]}`, String(1000 + ((i * 37) % 9000)), [[`m${i}`, "hakjeom", "등록완료"]], true, String(1000 + ((i * 53 + 7) % 9000)))),
    ...Array.from({ length: 120 }, (_, i) => lead(`담당${String.fromCharCode(0xac00 + i * 28)}`, String(2000 + i), [[`h${100 + i}`, "hakjeom", i % 3 ? "등록완료" : "취소"]])),
  ],
  staff2: [lead("타담당가망", "1111", [["h900", "hakjeom", "상담대기"]])],
};

let fail = null; // GET /mock?fail=500|garbage|slow|revoked|draft|payers|leads|memo|texts|moved, /mock?stale=90 (minutes since the last sync)
let stale = 3;
let calls = 0;
const drafts = [];
const memos = []; // GET /mock shows them
const TEXTS = [1, 2, 3].map((n) => ({ id: `absent${n}`, label: `부재 ${n}차`, text: `{이름}님, 안녕하세요. ${n === 1 ? "{대분류 통해서} 문의 주신 과정 " : ""}담당자 {담당자}입니다. (가짜 부재 ${n}차 문구)${n === 1 ? "\n☎ {담당자} {담당자번호}" : ""}` }));
const MANAGERS = { staff1: 11, staff2: 12 };
createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const json = (status, body) => res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(body));
  if (url.pathname === "/mock") {
    if (url.searchParams.has("fail")) fail = url.searchParams.get("fail") || null;
    if (url.searchParams.has("stale")) stale = Number(url.searchParams.get("stale"));
    return json(200, { calls, fail, stale, drafts, memos });
  }
  if (!["students", "leads", "memo", "license", "draft"].some((name) => url.pathname === `/api/hanpyeongtok/${name}`)) return json(404, {});
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const { token, deviceId, ...rest } = JSON.parse(body || "{}");
    const staff = /^hpt_(\w+)$/.exec(token ?? "")?.[1];
    if (!deviceId || !staff || !(staff in STUDENTS || staff === "waiting") || fail === "revoked") {
      return json(403, { ok: false, reason: "revoked", message: "사용이 해제된 토큰입니다. 관리자에게 문의해 주세요." });
    }
    if (url.pathname.endsWith("/license")) return json(200, { ok: true, userName: staff, checkAfterSec: 300, offlineGraceSec: 86400 });
    if (url.pathname.endsWith("/draft")) {
      drafts.push(rest); // GET /mock shows what would have gone to the AI
      if (fail === "draft") return json(500, { ok: false, message: "AI가 지금 답하지 않습니다. 잠시 뒤 다시 눌러 주세요." });
      const texts = { new: "안녕하세요, {이름}님. 학습담당자 {담당자}입니다.\n\n{과목} 강의를 확인해 주세요. (가짜 AI 문구)", shorter: "{이름}님, {과목} 강의를 확인해 주세요. (짧게)", softer: "{이름}님, 잘 지내고 계신가요? {과목} 강의를 한번 봐 주세요. (부드럽게)", again: "{이름}님, 반갑습니다. {과목} 강의 안내드려요. (다시)" };
      return setTimeout(() => json(200, { ok: true, text: texts[rest.wish] }), 1500);
    }
    if (url.pathname.endsWith("/leads")) {
      if (fail === "leads") return json(404, {}); // an office without it
      if (fail === "500") return json(500, { ok: false, message: "오피스가 담당 목록을 읽지 못했습니다. 잠시 뒤 다시 눌러 주세요." });
      if (fail === "garbage") return json(200, { ok: true, api: 1, user: { id: 1 }, people: [{ name: "홍길동" }] });
      if (fail === "slow") return;
      return json(200, { ok: true, api: 1, user: { id: MANAGERS[staff] ?? 13, name: staff }, people: LEADS[staff] ?? [], ...(fail !== "texts" && { texts: TEXTS }) });
    }
    if (url.pathname.endsWith("/memo")) {
      if (fail === "memo") return json(404, {}); // an office without it
      if (fail === "500") return json(500, { ok: false, message: "오피스에 저장하지 못했습니다. 잠시 뒤 다시 눌러 주세요." });
      const own = (LEADS[staff] ?? []).flatMap((person) => person.rows).filter((row) => rest.rows.includes(row.id));
      if (own.length !== rest.rows.length || fail === "moved") return json(409, { ok: false, message: "이제 내 담당이 아닌 사람이 1명 있어 저장하지 않았습니다. 목록을 새로고침한 뒤 다시 해 주세요." });
      memos.push(rest);
      if (rest.contactDate) for (const row of own) row.next = rest.contactDate;
      return json(200, { ok: true, count: rest.content ? own.length : 0, scheduled: rest.contactDate ? own.length : 0 });
    }
    calls++;
    if (fail === "500") return res.writeHead(500).end("<html>error</html>");
    if (fail === "garbage") return res.writeHead(200).end('{"ok":true,"api":1,"courses":[{"id":1,');
    if (fail === "slow") return; // never answers
    if (staff === "waiting") return json(200, { ok: false, error: "waiting", message: "SD에서 담당 학생을 아직 받지 못했습니다. 10분 뒤에 다시 확인해 주세요." });
    const courses = STUDENTS[staff];
    return json(200, {
      ok: true, api: 1, now: new Date().toISOString(), syncedAt: new Date(Date.now() - stale * 60_000).toISOString(),
      manager: { id: MANAGERS[staff], name: staff }, semesters, weeks, courses, attended: attended.filter(([id]) => courses.some((c) => c.id === id)),
      ...(fail !== "payers" && { payers: payersOf(staff) }), // an office from before 2026-12-17 does not send them
    });
  });
}).listen(PORT, "127.0.0.1", () => console.log(`mock office on http://localhost:${PORT}`));
