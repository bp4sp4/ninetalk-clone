// Fake office (POST /api/hanpyeongtok/students and /license) for testing without the real one. Usage: npm run mock-office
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
];
const weeks = semesters.flatMap((s, index) => {
  const first = { 0: 0, 1: -48, 2: -53, 3: -7, 4: -104 }[index];
  return Array.from({ length: 15 }, (_, i) => [s.id, i + 1, day(first + i * 7), day(first + i * 7 + 13), i === 7 || i === 14 ? 1 : 0]);
});

const course = (id, studentId, name, semester, lecture, extra = {}) => ({
  id, studentId, loginId: `test${studentId}`, name, semester, lecture, progress: 10 + (id * 7) % 80, status: "004002", statusName: "학습중", mid: "074001", final: "074001", ...extra,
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
    course(8, 107, "강미달", 4, "노인복지론"),
    course(9, 108, "조종강", 5, "정신건강론", { mid: "074004", final: "074004" }),
    course(10, 109, "윤취소", 1, "사회복지학개론", { status: "004005", statusName: "취소" }),
  ],
  staff2: [course(20, 201, "타담당학생", 1, "사회복지학개론")],
};
const attended = [[7, 1]];

let fail = null; // GET /mock?fail=500|garbage|slow|revoked, /mock?stale=90 (minutes since the last sync)
let stale = 3;
let calls = 0;
const MANAGERS = { staff1: 11, staff2: 12 };
createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const json = (status, body) => res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(body));
  if (url.pathname === "/mock") {
    if (url.searchParams.has("fail")) fail = url.searchParams.get("fail") || null;
    if (url.searchParams.has("stale")) stale = Number(url.searchParams.get("stale"));
    return json(200, { calls, fail, stale });
  }
  if (url.pathname !== "/api/hanpyeongtok/students" && url.pathname !== "/api/hanpyeongtok/license") return json(404, {});
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const { token, deviceId } = JSON.parse(body || "{}");
    const staff = /^hpt_(\w+)$/.exec(token ?? "")?.[1];
    if (!deviceId || !staff || !(staff in STUDENTS || staff === "waiting") || fail === "revoked") {
      return json(403, { ok: false, reason: "revoked", message: "사용이 해제된 토큰입니다. 관리자에게 문의해 주세요." });
    }
    if (url.pathname.endsWith("/license")) return json(200, { ok: true, userName: staff, checkAfterSec: 300, offlineGraceSec: 86400 });
    calls++;
    if (fail === "500") return res.writeHead(500).end("<html>error</html>");
    if (fail === "garbage") return res.writeHead(200).end('{"ok":true,"api":1,"courses":[{"id":1,');
    if (fail === "slow") return; // never answers
    if (staff === "waiting") return json(200, { ok: false, error: "waiting", message: "SD에서 담당 학생을 아직 받지 못했습니다. 10분 뒤에 다시 확인해 주세요." });
    const courses = STUDENTS[staff];
    return json(200, {
      ok: true, api: 1, now: new Date().toISOString(), syncedAt: new Date(Date.now() - stale * 60_000).toISOString(),
      manager: { id: MANAGERS[staff], name: staff }, semesters, weeks, courses, attended: attended.filter(([id]) => courses.some((c) => c.id === id)),
    });
  });
}).listen(PORT, "127.0.0.1", () => console.log(`mock office on http://localhost:${PORT}`));
