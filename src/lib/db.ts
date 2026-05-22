import Database from "better-sqlite3";
import fs from "fs";
import path from "path";

/**
 * SQLite location:
 * - In prod, set DATA_DIR to a mounted persistent volume (e.g. /app/data).
 * - Optionally set DB_PATH to point to an exact sqlite file path.
 */
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(process.cwd(), "data");
const DB_PATH = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(DATA_DIR, "draft.sqlite");

let dbSingleton: Database.Database | null = null;

export function db() {
  if (dbSingleton) return dbSingleton;

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  const database = new Database(DB_PATH);
  database.pragma("journal_mode = WAL"); // safer / better concurrency

  // --- Schema (versioned) ---
  database.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS drafts (
      code TEXT PRIMARY KEY,
      state_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL,
      ts INTEGER NOT NULL,
      type TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_events_code_ts ON events(code, ts);
  `);

  dbSingleton = database;
  return dbSingleton;
}

export function getDraftState(code: string): any | null {
  const row = db()
    .prepare("SELECT state_json FROM drafts WHERE code = ?")
    .get(code) as { state_json: string } | undefined;

  if (!row) return null;
  try {
    return JSON.parse(row.state_json);
  } catch {
    return null;
  }
}

export function saveDraftState(code: string, state: any) {
  const ts = Date.now();
  const state_json = JSON.stringify(state);

  db().prepare(
    `
    INSERT INTO drafts (code, state_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET
      state_json = excluded.state_json,
      updated_at = excluded.updated_at
    `
  ).run(code, state_json, ts);
}

export function appendEvent(code: string, type: string, payload: any) {
  db()
    .prepare("INSERT INTO events (code, ts, type, payload_json) VALUES (?, ?, ?, ?)")
    .run(code, Date.now(), type, JSON.stringify(payload ?? {}));
}
