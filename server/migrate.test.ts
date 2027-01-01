import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import Database from 'better-sqlite3'
import { AUTH_LAYOUT, openAuthDb } from './auth-db.ts'
import { hasDueFailures, rebuildReason } from './backfill.ts'
import { SAVES_STREAM, saveCursor } from './cursor.ts'
import { INDEX_LAYOUT, openIndex } from './db.ts'
import { Members } from './members.ts'
import { latestVersion, type Layout, versionOf } from './migrate.ts'
import { BOOKMARK, putRecord } from './records.ts'

const DID = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
let dir: string
let path: string
let copy: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'strandline-'))
  path = join(dir, 'x.db')
  copy = `${path}.before-upgrade.db`
})
afterEach(() => rmSync(dir, { recursive: true }))

const withStep = (layout: Layout, ...steps: string[]): Layout => ({ ...layout, steps: [...layout.steps, ...steps] })
const count = (db: Database.Database, table: string) => db.prepare(`SELECT count(*) FROM ${table}`).pluck().get()

function oldIndex(): void {
  const db = openIndex(path)
  putRecord(db, { did: DID, collection: BOOKMARK, rkey: 's1' }, { subject: 'https://example.com/', createdAt: '2026-01-01T00:00:00Z' })
  db.prepare("UPDATE link SET page_title = 'Kept'").run()
  saveCursor(db, SAVES_STREAM, 1)
  db.close()
}
function oldAuth(): void {
  const db = openAuthDb(path)
  db.prepare("INSERT INTO oauth_session VALUES (?, 'tokens')").run(DID)
  db.close()
}

test('an older index is upgraded in place, keeping saves and page titles', () => {
  oldIndex()
  // Rebuilds a table that saves refer to, the hardest kind of change.
  const db = openIndex(path, withStep(INDEX_LAYOUT, `
    DROP VIEW visible_save; DROP VIEW visible_share;
    CREATE TABLE new_link (id INTEGER PRIMARY KEY, normalized_url TEXT NOT NULL UNIQUE, page_title TEXT) STRICT;
    INSERT INTO new_link SELECT id, normalized_url, page_title FROM link;
    DROP TABLE link; ALTER TABLE new_link RENAME TO link;`, 'ALTER TABLE link ADD COLUMN extra TEXT'))
  assert.equal(versionOf(db), latestVersion(INDEX_LAYOUT) + 2)
  assert.deepEqual(db.prepare('SELECT page_title, extra FROM save JOIN link ON link.id = link_id').all(), [{ page_title: 'Kept', extra: null }])
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1)
  assert.equal(rebuildReason(db), null)
  db.close()
})

test('a new file ends up the same as an upgraded one', () => {
  oldIndex()
  const layout = withStep(INDEX_LAYOUT, 'ALTER TABLE follow ADD COLUMN extra TEXT')
  const schema = (db: Database.Database) => db.prepare('SELECT name, sql FROM sqlite_schema ORDER BY name').all()
  const [upgraded, fresh] = [openIndex(path, layout), openIndex(':memory:', layout)]
  assert.deepEqual(schema(upgraded), schema(fresh))
  assert.equal(versionOf(upgraded), versionOf(fresh))
  upgraded.close()
})

test('a step that fails, or breaks a reference, changes nothing', () => {
  oldIndex()
  for (const steps of [['DELETE FROM save', 'SELECT * FROM missing'], ['DELETE FROM link']]) {
    assert.throws(() => openIndex(path, withStep(INDEX_LAYOUT, ...steps)))
    const db = openIndex(path)
    assert.deepEqual([versionOf(db), count(db, 'save'), count(db, 'link')], [latestVersion(INDEX_LAYOUT), 1, 1])
    db.close()
  }
})

test('a file from a newer version is refused and left alone', () => {
  oldIndex()
  openIndex(path, withStep(INDEX_LAYOUT, 'CREATE TABLE later (x)')).close()
  assert.throws(() => openIndex(path), /newer version/)
  const db = new Database(path)
  assert.deepEqual([count(db, 'save'), count(db, 'later')], [1, 0])
  db.close()
})

test('an index older than the first step is left for a rebuild', () => {
  const old = new Database(path)
  old.exec('CREATE TABLE save (x); PRAGMA user_version = 1')
  old.close()
  const db = openIndex(path)
  assert.equal(versionOf(db), 1)
  assert.match(rebuildReason(db)!, /too old/)
  db.close()
})

test('an auth.db from before versions keeps its sign-ins, and those accounts are members', () => {
  const before = openAuthDb(path, { first: 1, steps: AUTH_LAYOUT.steps.slice(0, 1) })
  before.prepare("INSERT INTO oauth_session VALUES (?, 'tokens')").run(DID)
  before.pragma('user_version = 0')
  before.close()
  const db = openAuthDb(path)
  assert.deepEqual([versionOf(db), count(db, 'oauth_session')], [latestVersion(AUTH_LAYOUT), 1])
  assert.deepEqual(new Members(db).ask(DID), { isMember: true })
  db.close()
})

test('adding sign-in for the app signs nobody out', () => {
  const before = openAuthDb(path, { first: 1, steps: AUTH_LAYOUT.steps.slice(0, 4) })
  before.prepare("INSERT INTO oauth_session VALUES (?, 'tokens')").run(DID)
  before.prepare("INSERT INTO browser_session VALUES ('hash', ?, '2099-01-01T00:00:00.000Z')").run(DID)
  before.close()
  const db = openAuthDb(path)
  assert.deepEqual([versionOf(db), count(db, 'oauth_session'), count(db, 'browser_session'), count(db, 'app_sign_in')], [latestVersion(AUTH_LAYOUT), 1, 1, 0])
  db.close()
})

test('auth.db is copied, privately, until a start with nothing to upgrade', () => {
  oldAuth()
  const next = withStep(AUTH_LAYOUT, 'DELETE FROM oauth_session')
  openAuthDb(path, next).close()
  assert.equal(statSync(copy).mode & 0o777, 0o600)
  const saved = new Database(copy)
  assert.deepEqual([versionOf(saved), count(saved, 'oauth_session')], [latestVersion(AUTH_LAYOUT), 1])
  saved.close()
  openAuthDb(path, next).close()
  assert.ok(!existsSync(copy))
})

test('a failed auth.db upgrade can be tried again', () => {
  oldAuth()
  for (let i = 0; i < 2; i++) assert.throws(() => openAuthDb(path, withStep(AUTH_LAYOUT, 'DELETE FROM oauth_session; nonsense')))
  const db = openAuthDb(path)
  assert.equal(count(db, 'oauth_session'), 1)
  db.close()
})

test('failures from before they were timed are kept, and due at once', () => {
  const old = openIndex(path, { ...INDEX_LAYOUT, steps: INDEX_LAYOUT.steps.slice(0, 1) })
  old.prepare('INSERT INTO backfill_failure VALUES (?, ?, ?, ?)').run(DID, BOOKMARK, 'down', '2026-01-01T00:00:00.000Z')
  old.close()
  const db = openIndex(path)
  assert.deepEqual(db.prepare('SELECT did, attempts, retry_at FROM backfill_failure').all(), [{ did: DID, attempts: 1, retry_at: '' }])
  assert.equal(hasDueFailures(db), true)
  db.close()
})

test('an index from before comments keeps its rows, and rereads the repos that may hold some', () => {
  const old = openIndex(path, { ...INDEX_LAYOUT, steps: INDEX_LAYOUT.steps.slice(0, 2) })
  old.exec(`
    INSERT INTO account (did) VALUES ('did:a'), ('did:b');
    INSERT INTO link (id, normalized_url) VALUES (1, 'https://example.com/');
    INSERT INTO save VALUES ('at://a/1', 'did:a', 1, 'semble', 'https://example.com/', '[]', '2026-01-01', '2026-01-01', NULL),
                            ('at://b/1', 'did:b', 1, 'community', 'https://example.com/', '[]', '2026-01-01', '2026-01-01', NULL);
    INSERT INTO share VALUES ('at://a/2', 1, 'did:a', 'https://example.com/', '2026-01-01', '2026-01-01');
    INSERT INTO circle_read VALUES ('did:a', 'app.bsky.feed.post'), ('did:a', 'app.bsky.graph.follow');`)
  old.close()
  const db = openIndex(path)
  assert.deepEqual([count(db, 'visible_save'), count(db, 'visible_share')], [2, 1])
  assert.deepEqual(db.prepare('SELECT did, collection, attempts FROM backfill_failure').all(), [{ did: 'did:a', collection: 'network.cosmik.card', attempts: 0 }])
  assert.equal(hasDueFailures(db), true)
  assert.deepEqual(db.prepare('SELECT collection FROM circle_read').pluck().all(), ['app.bsky.graph.follow'])
  db.close()
})
