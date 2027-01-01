import { chmodSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import Database from 'better-sqlite3'
import { type Layout, latestVersion, migrate, versionOf } from './migrate.ts'

/**
 * auth.db holds the only data that can't be read back from the network, so it is never deleted.
 * Files made before versions were recorded say 0 and already have these tables, hence IF NOT EXISTS.
 */
const VERSION_1 = `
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

// Accounts signed in when this runs were here first, so they are members already.
const VERSION_2 = `
CREATE TABLE member (
  did TEXT PRIMARY KEY,
  requested_at TEXT NOT NULL,             -- when it first signed in
  joined_at TEXT,                         -- null while it waits
  removed_at TEXT                         -- set for an account kept out
) STRICT;
INSERT INTO member (did, requested_at, joined_at)
SELECT did, strftime('%Y-%m-%dT%H:%M:%fZ'), strftime('%Y-%m-%dT%H:%M:%fZ') FROM oauth_session;

-- One row.
CREATE TABLE admission (
  paused INTEGER NOT NULL,
  reported_on TEXT                        -- the last day whoever runs the server was told the numbers
) STRICT;
INSERT INTO admission VALUES (0, NULL);
`

// What whoever runs the server has hidden. See hidden.ts.
const VERSION_3 = `
CREATE TABLE hidden (
  kind TEXT NOT NULL,                     -- account, domain or link
  value TEXT NOT NULL,
  hidden_at TEXT NOT NULL,
  reason TEXT,
  PRIMARY KEY (kind, value)
) STRICT;
`

// How much Strandline is used, saying nothing about who by. See usage.ts.
const VERSION_4 = `
CREATE TABLE daily_total (
  day TEXT NOT NULL,                      -- in UTC
  what TEXT NOT NULL,
  total INTEGER NOT NULL,
  PRIMARY KEY (day, what)
) STRICT;
`

// Sign-ins the iOS app has still to collect. Once it does, its token is a row in browser_session like any other.
const VERSION_5 = `
CREATE TABLE app_sign_in (
  code_hash TEXT PRIMARY KEY,             -- the app is sent the code itself
  did TEXT NOT NULL,
  challenge TEXT NOT NULL,                -- the hash of a secret that only the app has
  expires_at TEXT NOT NULL
) STRICT;
`

export const AUTH_LAYOUT: Layout = { first: 1, steps: [VERSION_1, VERSION_2, VERSION_3, VERSION_4, VERSION_5] }

export function openAuthDb(path: string, layout = AUTH_LAYOUT): Database.Database {
  const db = new Database(path)
  if (path !== ':memory:') chmodSync(path, 0o600) // before WAL, whose files copy these permissions
  db.pragma('journal_mode = WAL')
  const version = versionOf(db)
  if (version > 0 && version < latestVersion(layout)) copyBeforeUpgrade(db)
  else if (version === latestVersion(layout)) rmSync(copyPath(path), { force: true }) // the last upgrade ran and started again
  migrate(db, layout)
  return db
}

const copyPath = (path: string) => `${path}.before-upgrade.db`

/** Kept until the next start that has nothing to upgrade. It holds live tokens, so only its owner may read it. */
function copyBeforeUpgrade(db: Database.Database): void {
  const path = copyPath(db.name)
  rmSync(path, { force: true })
  writeFileSync(path, '', { mode: 0o600 }) // VACUUM INTO accepts an empty file and keeps its permissions
  db.prepare('VACUUM INTO ?').run(path)
}

/** For a command run while the server is. It must leave sign-ins to the server, whose tokens work once. */
export function openAuthDbBesideServer(path: string): Database.Database {
  if (!existsSync(path)) throw new Error(`${path} does not exist yet. Start Strandline first.`)
  const db = new Database(path)
  if (versionOf(db) !== latestVersion(AUTH_LAYOUT)) throw new Error(`${path} has another layout. Start this version of Strandline first.`)
  return db
}

/** Null if nobody has signed in yet. */
export function openAuthDbReadonly(path: string): Database.Database | null {
  return existsSync(path) ? new Database(path, { readonly: true }) : null
}
