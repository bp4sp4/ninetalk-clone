// Fake PC program for testing the web dashboard without KakaoTalk.
// Implements the contract in ../../DAEMON_API.md.  Usage: npm run mock-daemon
import { createServer } from "node:http";

const PORT = Number(process.env.MOCK_DAEMON_PORT ?? 47301);
// localhost:3000 = npm run dev, 127.0.0.1:47300 = the desktop app (../desktop).
const ALLOWED_ORIGINS = new Set(
  (process.env.MOCK_DAEMON_ORIGINS ?? "http://localhost:3000,http://127.0.0.1:47300").split(","),
);

const SURNAMES = ["김", "이", "박", "최", "정", "강", "조", "윤", "장", "임"];
const GIVEN = ["민준", "서연", "도윤", "지우", "하준", "서윤", "은우", "지민", "예준", "수아", "시우", "하은"];
const NAMES = [
  ...SURNAMES.flatMap((surname, i) => GIVEN.slice(i % 4, (i % 4) + 4).map((given) => surname + given)),
  "김민준", // a second friend with the same display name
  "홍길동",
  "꽃집 사장님",
];
// Rows as the real daemon's OCR sees them: some names are flagged ocr_uncertain (including typical
// misreads of 김), and some rows are found but unreadable, so they only show up in unreadable_count.
const ROWS = [
  ...NAMES.map((name, i) => ({ name, uncertain: i % 9 === 4 })),
  { name: "7`도윤", uncertain: true },
  { name: "기하은", uncertain: true },
  { name: "NguyBn Van An", uncertain: true },
  // Named the way the staff do; mock-office.mjs has these as students who paid (or nearly, see web/lib/payers.ts).
  { name: "등사복)이예시 1003 고졸 당근" },
  { name: "등사복)박응시 1004 4년제 소개" },
  { name: "등사목)최미0믈 1005 대졸 당근", uncertain: true },
  { name: "등사복)정출석 7777 대졸" },
  { name: "등보육)남남남 1006 고졸 이예시" },
  { name: null },
  { name: null },
  { name: null },
];
// MOCK_DAEMON_FAIL_AT=20 makes a sync end with last_error after 20 rows, like a real OCR failure.
const FAIL_AT = Number(process.env.MOCK_DAEMON_FAIL_AT ?? 0);

// MOCK_DAEMON_CHECK=1: looks every name up after reading the list, like the Windows program with the old KakaoTalk.
const CHECKS = process.env.MOCK_DAEMON_CHECK === "1";

let state = { status: "Ready", syncCount: 0, rowIndex: 0, timer: null, result: [], summary: null, lastError: null };

function finishSync(extra = {}) {
  clearInterval(state.timer);
  state = { ...state, status: "Ready", timer: null, ...extra };
}

// Sending (DAEMON_API.md "발송"): one recipient per tick. A job with images is refused like an old PC
// program without image support (the Mac and Windows PC programs now send images). Every 7th recipient fails as not_found, to exercise failures.
// MOCK_DAEMON_FILES=1: takes photos and files, like the current PC programs. GET /mock/jobs lists what was received.
const TAKES_FILES = process.env.MOCK_DAEMON_FILES === "1";
const received = [];
let sendJob = { job_id: null, state: "done", results: [], timer: null, stopRequested: false };

function startSendJob({ job_id, recipients, interval_ms, split_send_count, send_mode, images = [], files = [], image_first }) {
  const attachments = { images: images.map((file) => file.name), files: files.map((file) => file.name), image_first };
  received.push({ job_id, recipients: recipients.map(({ name, text, texts, by_name }) => ({ name, text, texts, by_name })), ...attachments });
  sendJob = { job_id, state: "running", results: [], timer: null, stopRequested: false };
  state.status = "SendMessage";
  console.log(`send job ${job_id}: ${recipients.length} recipients, ${interval_ms}ms, ${send_mode} every ${split_send_count}`);
  let index = 0;
  sendJob.timer = setInterval(() => {
    const recipient = recipients[index++];
    sendJob.results.push(
      index % 7 === 0 ? { id: recipient.id, status: "failed", error: "not_found" } : { id: recipient.id, status: "sent" },
    );
    const finished = index >= recipients.length;
    if (finished || sendJob.stopRequested) {
      clearInterval(sendJob.timer);
      sendJob.state = finished ? "done" : "stopped";
      state.status = "Ready";
    }
  }, 600);
}

// moreThan: with more friends than that, the end of the list first, and how many friends there are is known from the start, like the Windows program.
function startSync(keyword, moreThan) {
  const fromBottom = ROWS.length > moreThan;
  state = { status: "GetKaoFriends", syncCount: 0, rowIndex: 0, timer: null, result: [], summary: null, lastError: null, shown: fromBottom ? ROWS.length : null };
  const order = fromBottom ? ROWS.toReversed() : ROWS;
  state.timer = setInterval(() => {
    // Reads a few rows per tick, like scrolling the friend list. Start-search filters what was read, as the real daemon does.
    const next = order.slice(state.rowIndex, state.rowIndex + 4);
    state.rowIndex += next.length;
    state.result.push(...next.filter((row) => row.name && (!keyword || row.name.includes(keyword))));
    state.syncCount = state.result.length;
    if (state.checking !== undefined) {
      state.checking += 1;
      if (state.checking >= state.result.length) finishSync({ checking: undefined });
    } else if (FAIL_AT > 0 && state.rowIndex >= FAIL_AT) {
      finishSync({ lastError: "친구 목록 스크롤이 멈췄습니다 (mock)" });
    } else if (state.rowIndex >= ROWS.length) {
      if (CHECKS) Object.assign(state, { checking: 0, summary: { expected: ROWS.length, unreadable: ROWS.filter((row) => !row.name).length } });
      else finishSync({ summary: { expected: ROWS.length, unreadable: ROWS.filter((row) => !row.name).length } });
    }
  }, 250);
}

// Looks people up like the Windows program, one per tick. MOCK_DAEMON_FIND=0: cannot, like the Mac program.
function startFind(texts) {
  state = { status: "GetKaoFriends", syncCount: 0, rowIndex: 0, timer: null, result: [], summary: null, lastError: null, checking: 0 };
  state.timer = setInterval(() => {
    for (const text of texts[state.checking]) {
      const hits = ROWS.filter((row) => row.name?.includes(text) && !state.result.includes(row));
      state.result.push(...hits);
      if (hits.length > 0) break;
    }
    state.syncCount = state.result.length;
    if (++state.checking >= texts.length) finishSync({ checking: undefined, summary: { expected: null, unreadable: 0 } });
  }, 250);
}

function send(res, origin, code, body) {
  const headers = { "Content-Type": "application/json; charset=utf-8" };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Vary"] = "Origin";
  }
  res.writeHead(code, headers);
  res.end(body === undefined ? "" : JSON.stringify(body));
}

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

createServer(async (req, res) => {
  const origin = req.headers.origin;
  const { pathname } = new URL(req.url ?? "/", `http://localhost:${PORT}`);

  if (req.method === "OPTIONS") {
    if (!origin || !ALLOWED_ORIGINS.has(origin)) return send(res, undefined, 403);
    res.writeHead(204, {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Private-Network": "true",
      "Access-Control-Max-Age": "600",
      Vary: "Origin",
    });
    return res.end();
  }

  try {
    if (req.method === "GET" && pathname === "/status") {
      return send(res, origin, 200, {
        status: state.status,
        version: "0.0.0-mock",
        images: TAKES_FILES,
        files: TAKES_FILES,
        multi: TAKES_FILES,
        current_sync_cnt: state.syncCount,
        current_check_cnt: state.checking ?? null,
        current_sent_order: state.status === "SendMessage" ? sendJob.results.length : undefined,
        last_error: state.status === "GetKaoFriends" ? null : state.lastError,
      });
    }
    if (req.method === "POST" && pathname === "/send") {
      const body = await readJson(req);
      if (!Array.isArray(body.recipients) || body.recipients.length === 0) return send(res, origin, 400, { ok: false, error: "recipients required" });
      if (!TAKES_FILES && Array.isArray(body.images) && body.images.length > 0) return send(res, origin, 400, { ok: false, error: "images_not_supported" });
      if (!TAKES_FILES && Array.isArray(body.files) && body.files.length > 0) return send(res, origin, 400, { ok: false, error: "files_not_supported" });
      if (state.status !== "Ready") return send(res, origin, 409, { ok: false, status: state.status });
      startSendJob(body);
      return send(res, origin, 202, { ok: true });
    }
    if (req.method === "GET" && pathname === "/send/result") {
      return send(res, origin, 200, { job_id: sendJob.job_id, state: sendJob.state, results: sendJob.results });
    }
    // New KakaoTalk friends, and friends who change their name: { names: [...], rename: { from: to } }
    if (req.method === "POST" && pathname === "/mock/friends") {
      const { names = [], rename = {} } = await readJson(req);
      for (const row of ROWS) row.name = rename[row.name] ?? row.name;
      ROWS.push(...names.map((name) => ({ name })));
      return send(res, origin, 200, { ok: true });
    }
    if (req.method === "GET" && pathname === "/mock/jobs") return send(res, origin, 200, received);
    if (req.method === "POST" && pathname === "/send/stop") {
      sendJob.stopRequested = true;
      return send(res, origin, 202, { ok: true });
    }
    if (req.method === "POST" && pathname === "/shutdown") {
      if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return send(res, origin, 415, { ok: false });
      // The desktop app's normal exit path (the real daemon removes its tray icon and restores KakaoTalk).
      send(res, origin, 202, { ok: true });
      return setTimeout(() => process.exit(0), 50);
    }
    if (req.method === "POST" && pathname === "/friends/synchronize") {
      const { mode, option, texts, moreThan } = await readJson(req);
      if (mode === "Stop") {
        finishSync({ checking: undefined });
        return send(res, origin, 202, { ok: true });
      }
      if (mode === "Find" && process.env.MOCK_DAEMON_FIND !== "0") {
        if (state.status !== "Ready") return send(res, origin, 409, { ok: false, status: state.status });
        startFind(texts);
        return send(res, origin, 202, { ok: true });
      }
      if (mode !== "Start-all" && mode !== "Start-search") return send(res, origin, 400, { ok: false, error: "unknown mode" });
      // (also refuses while a send job runs: status is SendMessage then)
      if (state.status !== "Ready") return send(res, origin, 409, { ok: false, status: state.status });
      startSync(mode === "Start-search" ? String(option ?? "").trim() : "", moreThan);
      return send(res, origin, 202, { ok: true });
    }
    if (req.method === "GET" && pathname === "/friends") {
      const counts = new Map();
      state.result.forEach(({ name }) => counts.set(name, (counts.get(name) ?? 0) + 1));
      return send(res, origin, 200, {
        friend_list: state.result.map(({ name, uncertain }) => ({ name, ocr_uncertain: uncertain })),
        duplicate_friend_list: [...counts].filter(([, n]) => n > 1).map(([name]) => name),
        // Optional fields; null / 0 when the read was stopped or failed before the end, like the real daemon.
        kakao_friend_count: state.summary?.expected ?? null,
        unreadable_count: state.summary?.unreadable ?? 0,
        shown_count: state.shown ?? null,
        // MOCK_DAEMON_CHECK=1: names are looked up after the reading; until then they may be misread.
        unchecked_count: CHECKS && !state.summary ? state.result.length : 0,
        // MOCK_DAEMON_OCR=poor: like a Windows PC where the good text recognizer did not start.
        ocr_precise: process.env.MOCK_DAEMON_OCR !== "poor",
      });
    }
    send(res, origin, 404, { ok: false, error: "not found" });
  } catch (error) {
    send(res, origin, 500, { ok: false, error: String(error) });
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`mock daemon on http://localhost:${PORT} (allowed origins: ${[...ALLOWED_ORIGINS].join(", ")})`);
});
