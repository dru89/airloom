import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ensureAccount, setAccountStatus } from './accounts.ts'
import { FOLLOW } from './circle.ts'
import { type Db, openIndex } from './db.ts'
import { friendsFeed, readingProgress } from './feed.ts'
import { ANNOTATION, BOOKMARK, CARD, putRecord } from './records.ts'
import { deletePost, parsePost, POST, pruneShares, putPost } from './shares.ts'

const [VIEWER, BOB, CAROL] = ['a', 'b', 'c'].map((c) => `did:plc:${c.repeat(24)}`) as [string, string, string]
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString()
const card = (uri: string) => ({ $type: 'app.bsky.embed.external', external: { uri, title: '', description: '' } })
const facet = (uri: string) => ({ index: { byteStart: 0, byteEnd: 1 }, features: [{ $type: 'app.bsky.richtext.facet#link', uri }] })
const urlsIn = (record: object) => [...(parsePost('k', { createdAt: ago(1), ...record })?.links.values() ?? [])]

function setUp(follows = [BOB, CAROL]): Db {
  const db = openIndex(':memory:')
  for (const did of [VIEWER, BOB, CAROL]) ensureAccount(db, did)
  for (const did of follows) db.prepare('INSERT INTO follow VALUES (?, ?, ?)').run(`at://${VIEWER}/${FOLLOW}/${did.slice(-1)}`, VIEWER, did)
  return db
}
const share = (db: Db, did: string, rkey: string, hours: number, ...urls: string[]) =>
  putPost(db, did, rkey, { text: '', createdAt: ago(hours), facets: urls.map(facet) })
const save = (db: Db, did: string, rkey: string, hours: number, subject: string) =>
  putRecord(db, { did, collection: BOOKMARK, rkey }, { subject, createdAt: ago(hours) })
const feedUrls = (db: Db) => friendsFeed(db, VIEWER).links.map((link) => link.url)

test('reads links from the card and the text, counting the same link once', () => {
  assert.deepEqual(urlsIn({ embed: card('https://example.com/1'), facets: [facet('https://example.com/2')] }), ['https://example.com/1', 'https://example.com/2'])
  assert.deepEqual(urlsIn({ embed: card('https://example.com/1?utm_source=bsky'), facets: [facet('http://www.example.com/1/')] }), ['https://example.com/1?utm_source=bsky'])
})

test('reads a card beside a quoted post, but nothing from the quoted post', () => {
  const record = { $type: 'app.bsky.embed.record', record: { uri: `at://${BOB}/${POST}/q`, cid: 'x' } }
  assert.deepEqual(urlsIn({ embed: { $type: 'app.bsky.embed.recordWithMedia', record, media: card('https://example.com/1') } }), ['https://example.com/1'])
  assert.deepEqual(urlsIn({ embed: record }), [])
})

test('ignores replies, GIFs, links to Bluesky and anything malformed', () => {
  assert.deepEqual(urlsIn({ reply: { parent: {}, root: {} }, facets: [facet('https://example.com/1')] }), [])
  assert.deepEqual(
    urlsIn({
      embed: card('https://static.klipy.com/x.gif'),
      facets: [
        facet('https://media.tenor.com/x.gif'), facet('https://bsky.app/profile/x'), facet('https://go.bsky.app/x'),
        facet('javascript:alert(1)'), { features: 'x' }, { features: [null, { uri: 'https://example.com/untyped' }] }, null,
        facet('https://notbsky.app/'),
      ],
    }),
    ['https://notbsky.app/'],
  )
  for (const record of [null, 'x', { embed: 'x', facets: 'x' }, { embed: { external: null } }]) assert.equal(parsePost('k', record), null)
})

test('a post with two links makes two entries, and one with the same link twice makes one', () => {
  const db = setUp()
  share(db, BOB, 'p1', 2, 'https://example.com/1', 'https://example.com/2')
  assert.deepEqual(feedUrls(db).toSorted(), ['https://example.com/1', 'https://example.com/2'])
  putPost(db, BOB, 'p2', { createdAt: ago(1), embed: card('https://example.com/3'), facets: [facet('https://example.com/3')] })
  assert.equal(feedUrls(db).filter((url) => url.endsWith('3')).length, 1)
})

test('editing a post replaces its shares, and deleting it removes them', () => {
  const db = setUp()
  share(db, BOB, 'p1', 1, 'https://example.com/1', 'https://example.com/2')
  share(db, BOB, 'p1', 1, 'https://example.com/2', 'https://example.com/3')
  assert.deepEqual(feedUrls(db).toSorted(), ['https://example.com/2', 'https://example.com/3'])
  deletePost(db, BOB, 'p1')
  assert.deepEqual(feedUrls(db), [])
})

test('groups saves and shares by link, newest first, once per account', () => {
  const db = setUp()
  save(db, CAROL, 's1', 5, 'https://example.com/both')
  share(db, BOB, 'p1', 3, 'https://example.com/both?utm_source=x')
  share(db, BOB, 'p2', 1, 'https://example.com/both')
  share(db, CAROL, 'p3', 2, 'https://example.com/other')
  putRecord(db, { did: CAROL, collection: CARD, rkey: 'c1' }, { type: 'URL', content: { url: 'https://example.com/both' }, createdAt: ago(6) })
  const { links } = friendsFeed(db, VIEWER)
  assert.deepEqual(links.map((link) => link.url), ['https://example.com/both', 'https://example.com/other'])
  assert.deepEqual(links[0]!.activity.map(({ kind, did, postUrl }) => [kind, did, postUrl]), [
    ['share', BOB, `https://bsky.app/profile/${BOB}/post/p2`],
    ['save', CAROL, null],
  ])
})

test('shows only active accounts the viewer follows, and an unfollow removes their links', () => {
  const db = setUp([BOB])
  save(db, VIEWER, 's0', 1, 'https://example.com/own')
  share(db, CAROL, 'p1', 1, 'https://example.com/stranger')
  share(db, BOB, 'p2', 1, 'https://example.com/friend')
  save(db, BOB, 's1', 1, 'https://example.com/saved')
  assert.equal(feedUrls(db).length, 2)
  assert.deepEqual(friendsFeed(db, CAROL).links, [])
  setAccountStatus(db, BOB, 'deactivated')
  assert.deepEqual(feedUrls(db), [])
  setAccountStatus(db, BOB, 'active')
  db.prepare('DELETE FROM follow WHERE subject_did = ?').run(BOB)
  assert.deepEqual(feedUrls(db), [])
})

test('keeps shares for 30 days', () => {
  const db = setUp()
  share(db, BOB, 'p1', 30 * 24 + 1, 'https://example.com/old')
  assert.equal(db.prepare('SELECT count(*) FROM share').pluck().get(), 0)
  share(db, BOB, 'p2', 29 * 24, 'https://example.com/kept')
  db.prepare('UPDATE share SET created_at = ?').run(ago(30 * 24 + 1))
  assert.deepEqual(feedUrls(db), [])
  pruneShares(db)
  assert.equal(db.prepare('SELECT count(*) FROM share').pluck().get(), 0)
})

test('never shows a saver’s title', () => {
  const db = setUp()
  save(db, BOB, 's1', 1, 'https://example.com/1')
  putRecord(db, { did: BOB, collection: ANNOTATION, rkey: 's1' }, { subject: `at://${BOB}/${BOOKMARK}/s1`, title: 'Relabelled', createdAt: ago(1) })
  assert.ok(!JSON.stringify(friendsFeed(db, VIEWER)).includes('Relabelled'))
})

test('pages through links that share a time without repeats', () => {
  const db = setUp()
  const createdAt = ago(1)
  for (let i = 0; i < 55; i++) putPost(db, BOB, `p${i}`, { createdAt, facets: [facet(`https://example.com/${i}`)] })
  const first = friendsFeed(db, VIEWER)
  const second = friendsFeed(db, VIEWER, first.cursor!)
  assert.deepEqual([first.links.length, second.links.length, second.cursor], [50, 5, null])
  assert.equal(new Set([...first.links, ...second.links].map((link) => link.url)).size, 55)
})

test('reports how many followed accounts have been read', () => {
  const db = setUp()
  const read = db.prepare('INSERT INTO circle_read VALUES (?, ?)')
  assert.deepEqual(readingProgress(db, VIEWER), { done: 0, total: 0 })
  read.run(VIEWER, FOLLOW)
  read.run(BOB, POST)
  assert.deepEqual(readingProgress(db, VIEWER), { done: 1, total: 2 })
  read.run(CAROL, POST)
  assert.equal(readingProgress(db, VIEWER), null)
})
