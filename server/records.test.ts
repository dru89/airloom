import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setAccountStatus } from './accounts.ts'
import { type Db, openIndex } from './db.ts'
import { ANNOTATION, BOOKMARK, CARD, deleteRecord, listRecordUris, putRecord } from './records.ts'

const ALICE = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const MALLORY = 'did:plc:mmmmmmmmmmmmmmmmmmmmmmmm'
const RKEY = '3n5jn4iw7lb2p' // 2026-12-25T22:23Z
const OTHER_RKEY = '3n5jn4itj2n2t'
const CREATED = '2026-12-01T10:00:00.000Z'
const saveUri = `at://${ALICE}/${BOOKMARK}/${RKEY}`

const bookmark = (fields = {}) => ({ $type: BOOKMARK, subject: 'https://example.com/a', createdAt: CREATED, ...fields })
const annotation = (fields = {}) => ({ $type: ANNOTATION, subject: saveUri, title: 'Mine', createdAt: CREATED, ...fields })
const card = (fields = {}) => ({
  $type: CARD,
  type: 'URL',
  content: { $type: `${CARD}#urlContent`, url: 'https://example.com/a' },
  createdAt: CREATED,
  ...fields,
})

const putBookmark = (db: Db, fields = {}, rkey = RKEY) =>
  putRecord(db, { did: ALICE, collection: BOOKMARK, rkey }, bookmark(fields))
const putAnnotation = (db: Db, fields = {}, did = ALICE, rkey = RKEY) =>
  putRecord(db, { did, collection: ANNOTATION, rkey }, annotation(fields))
const putCard = (db: Db, fields = {}, rkey = OTHER_RKEY) =>
  putRecord(db, { did: ALICE, collection: CARD, rkey }, card(fields))
const visible = (db: Db) => db.prepare<[], any>('SELECT * FROM visible_save ORDER BY record_uri').all()

test('indexes a bookmark', () => {
  const db = openIndex(':memory:')
  assert.equal(putBookmark(db, { subject: 'http://www.example.com/a/?utm_source=x', tags: ['one'] }), null)
  const [save] = visible(db)
  assert.equal(save.original_url, 'http://www.example.com/a/?utm_source=x')
  assert.equal(save.normalized_url, 'https://example.com/a')
  assert.equal(save.source, 'community')
  assert.equal(save.tags, '["one"]')
  assert.equal(save.saved_at, CREATED)
})

test('groups both sources under one link', () => {
  const db = openIndex(':memory:')
  putBookmark(db)
  putCard(db)
  assert.deepEqual(new Set(visible(db).map((s) => s.source)), new Set(['community', 'semble']))
  assert.equal(new Set(visible(db).map((s) => s.link_id)).size, 1)
})

test('putting a record again changes nothing, even when it was first seen', () => {
  const db = openIndex(':memory:')
  putBookmark(db)
  db.prepare("UPDATE save SET indexed_at = '2026-12-02T00:00:00.000Z'").run()
  const before = visible(db)
  putBookmark(db)
  assert.deepEqual(visible(db), before)
})

test('an update to something unusable removes the save', () => {
  const db = openIndex(':memory:')
  putBookmark(db)
  assert.equal(putBookmark(db, { subject: 'at://did:plc:abc/app.bsky.feed.post/1' }), 'no http(s) link')
  assert.deepEqual(visible(db), [])
})

test('a deleted record disappears', () => {
  const db = openIndex(':memory:')
  putBookmark(db)
  deleteRecord(db, { did: ALICE, collection: BOOKMARK, rkey: RKEY })
  assert.deepEqual(visible(db), [])
})

test('skips records with nothing usable in them', () => {
  const db = openIndex(':memory:')
  assert.equal(putRecord(db, { did: ALICE, collection: BOOKMARK, rkey: RKEY }, null), 'unreadable record')
  assert.equal(putBookmark(db, { subject: undefined }), 'no http(s) link')
  assert.equal(putBookmark(db, { subject: 42 }), 'no http(s) link')
  assert.equal(putCard(db, { content: undefined }), 'no http(s) link')
  assert.equal(putAnnotation(db, { subject: undefined }), 'unreadable record')
})

test('uses a card whose other fields break the lexicon', () => {
  const url = 'https://example.com/a'
  const $type = `${CARD}#urlContent`
  for (const fields of [
    { content: { url } }, // no $type
    { content: { $type, url, metadata: { imageUrl: '/og.png', author: ['A', 'B'], retrievedAt: 'today' } } },
    { content: { $type, url }, parentCard: { uri: 'nope', cid: '' } },
    { content: { $type, url: 'not a link' }, url },
  ]) {
    const db = openIndex(':memory:')
    assert.equal(putCard(db, fields), null)
    assert.equal(visible(db)[0].original_url, url)
    assert.equal(visible(db)[0].created_at, CREATED)
  }
})

test('treats a bad field as missing', () => {
  const db = openIndex(':memory:')
  for (const createdAt of [undefined, 'yesterday', '1', 5]) {
    assert.equal(putBookmark(db, { createdAt, tags: ['ok', 7, null] }), null)
    assert.match(visible(db)[0].created_at, /^2026-12-25T22:23:/)
    assert.equal(visible(db)[0].tags, '["ok"]')
  }
  assert.equal(putBookmark(db, { tags: 'one' }), null)
  assert.equal(visible(db)[0].tags, '[]')
  assert.equal(putAnnotation(db, { title: 7, note: 'Kept', image: '/og.png' }), null)
  assert.equal(visible(db)[0].saver_title, null)
  assert.equal(visible(db)[0].saver_note, 'Kept')
})

test('reads a card URL from content, then from the card', () => {
  const db = openIndex(':memory:')
  putCard(db, { url: 'https://example.com/outer' })
  assert.equal(visible(db)[0].original_url, 'https://example.com/a')
  putCard(db, { url: 'https://example.com/outer', content: { $type: `${CARD}#somethingElse` } })
  assert.equal(visible(db)[0].original_url, 'https://example.com/outer')
  assert.equal(putCard(db, { type: 'IMAGE' }), 'not a URL or note card')
})

const cardUri = `at://${ALICE}/${CARD}/${OTHER_RKEY}`
const NOTE_RKEY = '3n5jn4itj2n2u'
const noteCard = (fields = {}) => ({ type: 'NOTE', content: { text: ' Good on joins ' }, parentCard: { uri: cardUri, cid: 'x' }, createdAt: CREATED, ...fields })
const putNote = (db: Db, fields = {}, did = ALICE, rkey = NOTE_RKEY) => putRecord(db, { did, collection: CARD, rkey }, noteCard(fields))

test('joins a Semble note to its card whichever arrives first, and the newest wins', () => {
  for (const order of [[putCard, putNote], [putNote, putCard]]) {
    const db = openIndex(':memory:')
    for (const put of order) assert.equal(put(db), null)
    assert.equal(visible(db)[0].saver_note, 'Good on joins')
    putNote(db, { content: { text: 'Later' }, createdAt: '2026-12-02T10:00:00Z' }, ALICE, 'n2')
    assert.equal(visible(db)[0].saver_note, 'Later')
  }
})

test('listing and deleting cards covers notes', () => {
  const db = openIndex(':memory:')
  putCard(db)
  putNote(db)
  assert.deepEqual(listRecordUris(db, ALICE, CARD).toSorted(), [cardUri, `at://${ALICE}/${CARD}/${NOTE_RKEY}`])
  deleteRecord(db, { did: ALICE, collection: CARD, rkey: NOTE_RKEY })
  assert.equal(visible(db)[0].saver_note, null)
})

test("skips a note on nothing, with no words, or on someone else's card", () => {
  const db = openIndex(':memory:')
  putCard(db)
  assert.equal(putNote(db, { parentCard: undefined }), 'a note with no card or no text')
  assert.equal(putNote(db, { content: { text: '  ' } }), 'a note with no card or no text')
  assert.equal(putNote(db, {}, MALLORY), 'annotates another account')
  assert.equal(visible(db)[0].saver_note, null)
})

test('a card without createdAt gets its time from its record key', () => {
  const db = openIndex(':memory:')
  putCard(db, { createdAt: undefined }, RKEY)
  assert.match(visible(db)[0].created_at, /^2026-12-25T22:23:/)
  assert.equal(putCard(db, { createdAt: undefined }, 'not-a-tid'), 'no usable time')
})

test('a future createdAt sorts by when it was indexed', () => {
  const db = openIndex(':memory:')
  putBookmark(db, { createdAt: '2999-01-01T00:00:00Z' })
  const [save] = visible(db)
  assert.equal(save.saved_at, save.indexed_at)
})

test('joins an annotation to its bookmark whichever arrives first', () => {
  for (const order of [[putBookmark, putAnnotation], [putAnnotation, putBookmark]]) {
    const db = openIndex(':memory:')
    for (const put of order) put(db)
    assert.equal(visible(db)[0].saver_title, 'Mine')
  }
})

test("ignores an annotation of someone else's bookmark", () => {
  const db = openIndex(':memory:')
  putBookmark(db)
  assert.equal(putAnnotation(db, { title: 'Hijacked' }, MALLORY), 'annotates another account')
  assert.equal(visible(db)[0].saver_title, null)
})

test('prefers the annotation with the matching key, then the newest', () => {
  const db = openIndex(':memory:')
  putBookmark(db)
  putAnnotation(db, { title: 'Older', createdAt: '2026-12-02T00:00:00Z' }, ALICE, '3n5jn4itj2n22')
  putAnnotation(db, { title: 'Newer', createdAt: '2026-12-03T00:00:00Z' }, ALICE, '3n5jn4itj2n23')
  assert.equal(visible(db)[0].saver_title, 'Newer')
  putAnnotation(db, { title: 'Same key', createdAt: '2026-12-01T00:00:00Z' })
  assert.equal(visible(db)[0].saver_title, 'Same key')
})

test('hides an inactive account until it returns, and removes a deleted one', () => {
  const db = openIndex(':memory:')
  putBookmark(db)
  putAnnotation(db)
  putNote(db)
  setAccountStatus(db, ALICE, 'deactivated')
  assert.equal(visible(db).length, 0)
  setAccountStatus(db, ALICE, 'active')
  assert.equal(visible(db).length, 1)
  setAccountStatus(db, ALICE, 'deleted')
  for (const table of ['save', 'annotation', 'note', 'account']) {
    assert.equal(db.prepare(`SELECT count(*) FROM ${table}`).pluck().get(), 0)
  }
})

test('listRecordUris keeps the two save collections apart', () => {
  const db = openIndex(':memory:')
  putBookmark(db)
  putCard(db)
  assert.deepEqual(listRecordUris(db, ALICE, BOOKMARK), [saveUri])
})
