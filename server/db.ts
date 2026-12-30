import { existsSync, rmSync } from 'node:fs'
import Database from 'better-sqlite3'
import { isEmpty, type Layout, migrate, versionOf } from './migrate.ts'

export type Db = Database.Database

const VERSION_2 = `
CREATE TABLE account (
  did TEXT PRIMARY KEY,
  handle TEXT,                            -- null unless it resolves back to the DID
  pds_url TEXT,
  status TEXT NOT NULL DEFAULT 'active'
) STRICT;

CREATE TABLE link (
  id INTEGER PRIMARY KEY,
  normalized_url TEXT NOT NULL UNIQUE,
  page_title TEXT,
  page_description TEXT,
  fetch_status TEXT,
  fetched_at TEXT
) STRICT;

CREATE TABLE save (
  record_uri TEXT PRIMARY KEY,
  did TEXT NOT NULL,
  link_id INTEGER NOT NULL REFERENCES link (id),
  source TEXT NOT NULL CHECK (source IN ('community', 'semble')),
  original_url TEXT NOT NULL,
  tags TEXT NOT NULL,                     -- JSON array
  created_at TEXT NOT NULL,               -- all times are ISO 8601 in UTC, so they sort as text
  indexed_at TEXT NOT NULL,
  space_uri TEXT
) STRICT;
CREATE INDEX save_did ON save (did);
CREATE INDEX save_link ON save (link_id);
CREATE INDEX save_created ON save (created_at);

CREATE TABLE annotation (
  record_uri TEXT PRIMARY KEY,
  did TEXT NOT NULL,
  subject_uri TEXT NOT NULL,              -- no foreign key: either record can arrive first
  title TEXT,
  description TEXT,
  note TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX annotation_did ON annotation (did);
CREATE INDEX annotation_subject ON annotation (subject_uri);

CREATE TABLE share (
  record_uri TEXT NOT NULL,
  link_id INTEGER NOT NULL REFERENCES link (id),
  did TEXT NOT NULL,
  original_url TEXT NOT NULL,
  created_at TEXT NOT NULL,
  indexed_at TEXT NOT NULL,
  PRIMARY KEY (record_uri, link_id)       -- one post can hold several links
) STRICT;
CREATE INDEX share_did ON share (did);

CREATE TABLE follow (
  record_uri TEXT PRIMARY KEY,            -- all a delete event says about an unfollow
  follower_did TEXT NOT NULL,
  subject_did TEXT NOT NULL
) STRICT;
CREATE INDEX follow_pair ON follow (follower_did, subject_did);
CREATE INDEX follow_subject ON follow (subject_did);

-- Follows and posts already read from their repos, so a restart reads only what is missing.
CREATE TABLE circle_read (
  did TEXT NOT NULL,
  collection TEXT NOT NULL,
  PRIMARY KEY (did, collection)
) STRICT;

CREATE TABLE sync_cursor (
  stream TEXT PRIMARY KEY,
  seq INTEGER NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE backfill_failure (
  did TEXT NOT NULL,
  collection TEXT NOT NULL,
  error TEXT NOT NULL,
  failed_at TEXT NOT NULL,
  PRIMARY KEY (did, collection)
) STRICT;

-- Public saves from active accounts, each joined to its annotation. Read saves through this
-- view so that no query forgets either filter. If several annotations name one save, the one
-- sharing its record key wins, then the newest.
CREATE VIEW visible_save AS
SELECT
  save.*,
  min(save.created_at, save.indexed_at) AS saved_at,
  account.handle,
  link.normalized_url,
  link.page_title,
  annotation.title AS saver_title,
  annotation.description AS saver_description,
  annotation.note AS saver_note
FROM save
JOIN account ON account.did = save.did AND account.status = 'active'
JOIN link ON link.id = save.link_id
LEFT JOIN annotation ON annotation.record_uri = (
  SELECT a.record_uri FROM annotation a
  WHERE a.subject_uri = save.record_uri AND a.did = save.did
  ORDER BY
    a.record_uri = replace(save.record_uri, '/community.lexicon.bookmarks.bookmark/', '/com.kipclip.annotation/') DESC,
    a.created_at DESC
  LIMIT 1
)
WHERE save.space_uri IS NULL;

-- Shares from active accounts.
CREATE VIEW visible_share AS
SELECT share.*, min(share.created_at, share.indexed_at) AS shared_at, account.handle
FROM share JOIN account ON account.did = share.did AND account.status = 'active';
`

// Failures from before this are due at once.
const VERSION_3 = `
ALTER TABLE backfill_failure ADD COLUMN attempts INTEGER NOT NULL DEFAULT 1; -- failures in a row
ALTER TABLE backfill_failure ADD COLUMN retry_at TEXT NOT NULL DEFAULT '';
`

// Adds the words people write about links. The repos that may hold some are marked to be read
// again: Semble repos as failures that are due, and posts as not read yet. Old rows stay until then.
const VERSION_4 = `
DROP VIEW visible_save;
DROP VIEW visible_share;

-- A Semble note on one of the same account's cards.
CREATE TABLE note (
  record_uri TEXT PRIMARY KEY,
  did TEXT NOT NULL,
  subject_uri TEXT NOT NULL,              -- no foreign key: either record can arrive first
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX note_did ON note (did);
CREATE INDEX note_subject ON note (subject_uri);

ALTER TABLE share ADD COLUMN text TEXT;   -- what the post says, without the links it spells out

-- As before, with notes from Semble too.
CREATE VIEW visible_save AS
SELECT
  save.*,
  min(save.created_at, save.indexed_at) AS saved_at,
  account.handle,
  link.normalized_url,
  link.page_title,
  annotation.title AS saver_title,
  annotation.description AS saver_description,
  CASE save.source
    WHEN 'community' THEN annotation.note
    ELSE (SELECT text FROM note WHERE note.subject_uri = save.record_uri ORDER BY note.created_at DESC LIMIT 1)
  END AS saver_note
FROM save
JOIN account ON account.did = save.did AND account.status = 'active'
JOIN link ON link.id = save.link_id
LEFT JOIN annotation ON annotation.record_uri = (
  SELECT a.record_uri FROM annotation a
  WHERE a.subject_uri = save.record_uri AND a.did = save.did
  ORDER BY
    a.record_uri = replace(save.record_uri, '/community.lexicon.bookmarks.bookmark/', '/com.kipclip.annotation/') DESC,
    a.created_at DESC
  LIMIT 1
)
WHERE save.space_uri IS NULL;

CREATE VIEW visible_share AS
SELECT share.*, min(share.created_at, share.indexed_at) AS shared_at, account.handle
FROM share JOIN account ON account.did = share.did AND account.status = 'active';

INSERT OR IGNORE INTO backfill_failure (did, collection, error, failed_at, attempts, retry_at)
SELECT DISTINCT did, 'network.cosmik.card', 'Notes not read yet', strftime('%Y-%m-%dT%H:%M:%fZ'), 0, '' FROM save WHERE source = 'semble';
DELETE FROM circle_read WHERE collection = 'app.bsky.feed.post';
`

// A copy of the list in auth.db, and which links it covers. See hidden.ts.
const VERSION_5 = `
CREATE TABLE hidden (
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (kind, value)
) STRICT;
ALTER TABLE link ADD COLUMN is_hidden INTEGER NOT NULL DEFAULT 0;
CREATE INDEX hidden_link ON link (id) WHERE is_hidden = 1;
`

export const INDEX_LAYOUT: Layout = { first: 2, steps: [VERSION_2, VERSION_3, VERSION_4, VERSION_5] }

/** True for an index from before the first step, which can only be rebuilt. */
export function isTooOld(db: Db, layout = INDEX_LAYOUT): boolean {
  return !isEmpty(db) && versionOf(db) < layout.first
}

/** Opens an index, creating it if the file is missing and upgrading it unless it is too old. */
export function openIndex(path: string, layout = INDEX_LAYOUT): Db {
  const db = new Database(path)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  if (!isTooOld(db, layout)) migrate(db, layout)
  return db
}

export function openIndexReadonly(path: string): Db {
  if (!existsSync(path)) throw new Error(`${path} does not exist yet. Run npm start or npm run rebuild first.`)
  return new Database(path, { readonly: true })
}

export function deleteIndex(path: string): void {
  for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true })
}

export function now(): string {
  return new Date().toISOString()
}
