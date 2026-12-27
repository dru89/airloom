import { chmodSync, existsSync } from 'node:fs'
import Database from 'better-sqlite3'

/**
 * auth.db holds the only data that can't be read back from the network, so it is never deleted.
 * Change its schema with a migration.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS oauth_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS oauth_session (
  did TEXT PRIMARY KEY,
  value TEXT NOT NULL                     -- tokens and the key they are bound to
) STRICT;

CREATE TABLE IF NOT EXISTS browser_session (
  token_hash TEXT PRIMARY KEY,            -- the cookie holds the token itself
  did TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;
`

export function openAuthDb(path: string): Database.Database {
  const db = new Database(path)
  if (path !== ':memory:') chmodSync(path, 0o600) // before WAL, whose files copy these permissions
  db.pragma('journal_mode = WAL')
  db.exec(SCHEMA)
  return db
}

/** Null if nobody has signed in yet. */
export function openAuthDbReadonly(path: string): Database.Database | null {
  return existsSync(path) ? new Database(path, { readonly: true }) : null
}
