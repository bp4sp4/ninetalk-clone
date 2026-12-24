import "server-only";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";

// The desktop app points this at its user-data folder; the web dev server keeps using ./data.
export const DATA_DIR = process.env.NINETALK_DATA_DIR || path.join(process.cwd(), "data");

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  kakao_id      TEXT NOT NULL UNIQUE,
  nickname      TEXT NOT NULL,
  profile_image TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS friends (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  sender_type TEXT NOT NULL DEFAULT 'Honorific' CHECK (sender_type IN ('Honorific', 'TalkDown')),
  memo        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS friends_user ON friends(user_id, name);

CREATE TABLE IF NOT EXISTS groups (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- The group this one is a subgroup of. One level only.
  parent_id  INTEGER REFERENCES groups(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id  INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  friend_id INTEGER NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, friend_id)
);

-- KakaoTalk friends seen while new ones are looked for (auto/friends.ts), by the name as it was read.
CREATE TABLE IF NOT EXISTS seen_friends (
  name TEXT PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS send_jobs (
  id               INTEGER PRIMARY KEY,
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title            TEXT NOT NULL,
  honorific_text   TEXT NOT NULL,
  talkdown_text    TEXT NOT NULL,
  speed_rate       INTEGER NOT NULL,
  split_send_count INTEGER,
  interval_ms      INTEGER,
  send_mode        TEXT,
  image_first      INTEGER NOT NULL DEFAULT 0,
  status           TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'done', 'canceled')),
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS send_job_recipients (
  id          INTEGER PRIMARY KEY,
  job_id      INTEGER NOT NULL REFERENCES send_jobs(id) ON DELETE CASCADE,
  friend_id   INTEGER REFERENCES friends(id) ON DELETE SET NULL,
  name        TEXT NOT NULL,
  sender_type TEXT NOT NULL,
  text        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  error       TEXT,
  by_name     INTEGER NOT NULL DEFAULT 0,
  student_id  INTEGER
);

CREATE TABLE IF NOT EXISTS send_job_files (
  id        INTEGER PRIMARY KEY,
  job_id    INTEGER NOT NULL REFERENCES send_jobs(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  mime      TEXT NOT NULL,
  size      INTEGER NOT NULL,
  path      TEXT NOT NULL
);

-- Students (from the office) and automatic notices (lib/students.ts, lib/auto).
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- The office's last answer; replaced as a whole.
CREATE TABLE IF NOT EXISTS sd_snapshot (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  fetched_at INTEGER NOT NULL,
  body       TEXT NOT NULL
);

-- Which KakaoTalk friend a student is. Automatic notices go only to rows here.
CREATE TABLE IF NOT EXISTS student_links (
  student_id INTEGER PRIMARY KEY,
  kakao_name TEXT NOT NULL UNIQUE,
  linked_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
-- The office's list of the people this staff member looks after (lib/office-leads.ts). mark: of which token.
CREATE TABLE IF NOT EXISTS office_leads (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  fetched_at INTEGER NOT NULL,
  mark       TEXT NOT NULL,
  body       TEXT NOT NULL
);
-- Which KakaoTalk friend somebody of that list is. One person can have several rows in the office.
CREATE TABLE IF NOT EXISTS office_links (
  row_id     TEXT PRIMARY KEY,
  kakao_name TEXT NOT NULL,
  -- The friend was removed or renamed here since. A friend of that name later may be somebody else.
  gone       INTEGER NOT NULL DEFAULT 0,
  -- Tied by itself, because name and number are the same.
  auto       INTEGER NOT NULL DEFAULT 0
);
-- Ties staff took back: never made again by itself.
CREATE TABLE IF NOT EXISTS office_refused (
  row_id     TEXT NOT NULL,
  kakao_name TEXT NOT NULL,
  PRIMARY KEY (row_id, kakao_name)
);
CREATE TRIGGER IF NOT EXISTS office_links_removed AFTER DELETE ON friends BEGIN
  UPDATE office_links SET gone = 1 WHERE kakao_name = OLD.name AND NOT EXISTS (SELECT 1 FROM friends WHERE name = OLD.name);
END;
CREATE TRIGGER IF NOT EXISTS office_links_renamed AFTER UPDATE OF name ON friends BEGIN
  UPDATE office_links SET gone = 1 WHERE kakao_name = OLD.name AND NOT EXISTS (SELECT 1 FROM friends WHERE name = OLD.name);
END;
CREATE TABLE IF NOT EXISTS student_auto_off (
  student_id INTEGER PRIMARY KEY
);
-- 올케어반 students, marked by the staff: neither the SD site nor the office says who they are.
CREATE TABLE IF NOT EXISTS student_all_care (
  student_id INTEGER PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS auto_rules (
  kind        TEXT PRIMARY KEY,
  enabled_at  INTEGER,
  send_time   TEXT NOT NULL,
  text        TEXT NOT NULL,
  image_first INTEGER NOT NULL DEFAULT 0,
  dates       TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS auto_rule_files (
  id        INTEGER PRIMARY KEY,
  kind      TEXT NOT NULL REFERENCES auto_rules(kind) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  mime      TEXT NOT NULL,
  size      INTEGER NOT NULL,
  path      TEXT NOT NULL
);

-- One row per rule and day. approved: a person pressed "보내기" for it.
CREATE TABLE IF NOT EXISTS auto_runs (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL,
  run_date   TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('planned', 'sending', 'done', 'empty', 'held', 'missed', 'canceled', 'failed')),
  send_at    INTEGER,
  approved   INTEGER NOT NULL DEFAULT 0,
  people     INTEGER NOT NULL DEFAULT 0,
  note       TEXT NOT NULL DEFAULT '',
  job_id     INTEGER REFERENCES send_jobs(id) ON DELETE SET NULL,
  UNIQUE (kind, run_date)
);

-- Written before a message goes out: the same notice never goes to a student twice. Removed again only for a
-- recipient who certainly did not get it.
CREATE TABLE IF NOT EXISTS auto_sends (
  notice_key   TEXT NOT NULL,
  student_id   INTEGER NOT NULL,
  job_id       INTEGER NOT NULL,
  recipient_id INTEGER NOT NULL,
  PRIMARY KEY (notice_key, student_id)
);

-- Texts the staff keep for themselves, next to the seven notices.
CREATE TABLE IF NOT EXISTS saved_texts (
  id      INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label   TEXT NOT NULL,
  text    TEXT NOT NULL,
  image_first INTEGER NOT NULL DEFAULT 0,
  UNIQUE (user_id, label)
);
CREATE TABLE IF NOT EXISTS saved_text_files (
  id        INTEGER PRIMARY KEY AUTOINCREMENT, -- never used twice: an old list on screen must not get another photo
  text_id   INTEGER NOT NULL REFERENCES saved_texts(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  mime      TEXT NOT NULL,
  size      INTEGER NOT NULL,
  path      TEXT NOT NULL
);
`;

const SCHEMA_VERSION = 9;

const globalForDb = globalThis as unknown as { ninetalkDb?: DatabaseSync; ninetalkSchema?: number };

/** Columns added after the first release; CREATE TABLE IF NOT EXISTS does not add them to old files. */
function migrate(conn: DatabaseSync) {
  const columns = conn.prepare("PRAGMA table_info(send_job_recipients)").all() as { name: string }[];
  if (!columns.some((column) => column.name === "error")) {
    conn.exec("ALTER TABLE send_job_recipients ADD COLUMN error TEXT");
  }
  if (!columns.some((column) => column.name === "by_name")) {
    conn.exec("ALTER TABLE send_job_recipients ADD COLUMN by_name INTEGER NOT NULL DEFAULT 0");
  }
  if (!columns.some((column) => column.name === "student_id")) {
    conn.exec("ALTER TABLE send_job_recipients ADD COLUMN student_id INTEGER");
  }
  // Send speed as interval + KakaoTalk restart cycle (lib/send-speed.ts). Old jobs keep NULL here.
  const jobColumns = conn.prepare("PRAGMA table_info(send_jobs)").all() as { name: string }[];
  if (!jobColumns.some((column) => column.name === "interval_ms")) {
    conn.exec("ALTER TABLE send_jobs ADD COLUMN interval_ms INTEGER");
  }
  if (!jobColumns.some((column) => column.name === "send_mode")) {
    conn.exec("ALTER TABLE send_jobs ADD COLUMN send_mode TEXT");
  }
  if (!jobColumns.some((column) => column.name === "memo")) {
    conn.exec("ALTER TABLE send_jobs ADD COLUMN memo TEXT NOT NULL DEFAULT ''");
  }
  const groupColumns = conn.prepare("PRAGMA table_info(groups)").all() as { name: string }[];
  if (!groupColumns.some((column) => column.name === "parent_id")) {
    conn.exec("ALTER TABLE groups ADD COLUMN parent_id INTEGER REFERENCES groups(id) ON DELETE SET NULL");
  }
  const linkColumns = conn.prepare("PRAGMA table_info(office_links)").all() as { name: string }[];
  if (!linkColumns.some((column) => column.name === "gone")) {
    conn.exec("ALTER TABLE office_links ADD COLUMN gone INTEGER NOT NULL DEFAULT 0");
  }
  if (!linkColumns.some((column) => column.name === "auto")) {
    conn.exec("ALTER TABLE office_links ADD COLUMN auto INTEGER NOT NULL DEFAULT 0");
  }
  const textColumns = conn.prepare("PRAGMA table_info(saved_texts)").all() as { name: string }[];
  if (!textColumns.some((column) => column.name === "image_first")) {
    conn.exec("ALTER TABLE saved_texts ADD COLUMN image_first INTEGER NOT NULL DEFAULT 0");
  }
}

function connection(): DatabaseSync {
  if (!globalForDb.ninetalkDb) {
    mkdirSync(DATA_DIR, { recursive: true });
    // Build workers may open the file at the same time; wait for the lock instead of failing.
    globalForDb.ninetalkDb = new DatabaseSync(path.join(DATA_DIR, "ninetalk.db"), { timeout: 5000 });
  }
  // A connection kept across dev hot reloads may predate the current schema.
  if (globalForDb.ninetalkSchema !== SCHEMA_VERSION) {
    globalForDb.ninetalkDb.exec(SCHEMA);
    migrate(globalForDb.ninetalkDb);
    globalForDb.ninetalkSchema = SCHEMA_VERSION;
  }
  return globalForDb.ninetalkDb;
}

// Opened on first use (not at import), and reused across dev hot reloads.
export const db = new Proxy({} as DatabaseSync, {
  get(_target, prop) {
    const conn = connection();
    const value = Reflect.get(conn, prop);
    return typeof value === "function" ? value.bind(conn) : value;
  },
});

export function transaction<T>(fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export const getSetting = (key: string): string | null =>
  (db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;

export function setSetting(key: string, value: string | null) {
  if (value === null) db.prepare("DELETE FROM settings WHERE key = ?").run(key);
  else db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}
