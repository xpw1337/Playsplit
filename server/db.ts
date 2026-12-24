import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

export function openDb(dataDir: string): Db {
  if (dataDir !== ':memory:') mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dataDir === ':memory:' ? dataDir : join(dataDir, 'playsplit.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS sessions (
      id_hash TEXT PRIMARY KEY,
      user_id TEXT,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS oauth_states (
      state TEXT PRIMARY KEY,
      session_hash TEXT NOT NULL,
      service TEXT NOT NULL,
      verifier TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    -- One row for each connected YouTube or Spotify account. The tokens are encrypted.
    CREATE TABLE IF NOT EXISTS accounts (
      service TEXT NOT NULL,
      external_id TEXT NOT NULL,
      user_id TEXT,
      name TEXT NOT NULL,
      image TEXT,
      access_token TEXT NOT NULL,
      refresh_token TEXT,
      token_expires_at INTEGER NOT NULL,
      PRIMARY KEY (service, external_id)
    );
    -- A split belongs to the music account, not to the user. The user can thus
    -- find it again after a new login with the same account.
    CREATE TABLE IF NOT EXISTS splits (
      id TEXT PRIMARY KEY,
      service TEXT NOT NULL,
      external_id TEXT NOT NULL,
      status TEXT NOT NULL,
      doc TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS splits_by_account ON splits (service, external_id);
    CREATE TABLE IF NOT EXISTS cache (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
  `);
  return db;
}

/** Removes old sessions, login attempts and cached research. */
export function removeExpired(db: Db, now = Date.now()): void {
  for (const table of ['sessions', 'oauth_states', 'cache']) {
    db.prepare(`DELETE FROM ${table} WHERE expires_at < ?`).run(now);
  }
}

const DAY = 24 * 60 * 60 * 1000;

export class Cache {
  #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  /** Returns undefined if there is no entry. A stored null is a valid value. */
  get<T>(key: string): T | undefined {
    const row = this.#db.prepare('SELECT value FROM cache WHERE key = ? AND expires_at > ?').get(key, Date.now());
    return row ? (JSON.parse(row['value'] as string) as T) : undefined;
  }

  set(key: string, value: unknown, days: number): void {
    this.#db
      .prepare('INSERT OR REPLACE INTO cache (key, value, expires_at) VALUES (?, ?, ?)')
      .run(key, JSON.stringify(value), Date.now() + days * DAY);
  }
}
