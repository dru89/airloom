import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ensureAccount, setAccountStatus } from './accounts.ts'
import { FOLLOW } from './circle.ts'
import { type Db, openIndex } from './db.ts'
import { parseDomain } from './domain.ts'
import { countLinks, foldedLinks, friendsFeed, listLinks, readingProgress } from './feed.ts'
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
  const everything = { followedBy: VIEWER, shares: true }
  const first = listLinks(db, everything)
  const second = listLinks(db, everything, first.cursor!)
  assert.deepEqual([first.links.length, second.links.length, second.cursor], [50, 5, null])
  assert.equal(new Set([...first.links, ...second.links].map((link) => link.url)).size, 55)
})

test('a domain has its front page and every path, and no look-alike hosts', () => {
  const db = setUp()
  const from = ['https://example.com', 'https://www.example.com/a', 'http://example.com/?q=1', 'https://example.com/#/route', 'https://example.com:8080/b']
  const not = ['https://example.com.au/a', 'https://example.community/', 'https://example.co/', 'https://sub.example.com/a', 'https://example.com-x.net/', 'https://other.net/https://example.com/']
  for (const [i, url] of [...from, ...not].entries()) save(db, BOB, `s${i}`, i + 1, url)
  assert.deepEqual(listLinks(db, { domain: 'example.com', shares: false }).links.map(({ url }) => url), from)
  assert.equal(countLinks(db, { domain: 'example.com', shares: false }), from.length)
})

test('reads a domain as normalized URLs write it, and nothing else', () => {
  assert.equal(parseDomain('WWW.Example.com'), 'example.com')
  assert.equal(parseDomain('bücher.example'), 'xn--bcher-kva.example')
  for (const text of ['', 'example.com/path', 'example.com?q', 'example.com:8080', 'a b', '%']) assert.equal(parseDomain(text), null, text)
})

test('narrows links to a domain, to followed accounts and to one account', () => {
  const db = setUp([BOB])
  save(db, BOB, 's1', 4, 'https://example.com/both')
  save(db, CAROL, 's2', 3, 'https://example.com/both')
  share(db, BOB, 'p1', 2, 'https://example.com/posted')
  save(db, BOB, 's3', 1, 'https://other.net/')
  const urls = (filter: Parameters<typeof listLinks>[1]) => listLinks(db, filter).links.map(({ url }) => url.split('/').at(-1) || 'front')
  const domain = 'example.com'
  assert.deepEqual(urls({ domain, shares: false }), ['both'])
  assert.deepEqual(urls({ domain, followedBy: VIEWER, shares: true }), ['posted', 'both'])
  assert.deepEqual(listLinks(db, { domain, followedBy: VIEWER, shares: true }).links[1]!.activity.map(({ did }) => did), [BOB])
  assert.equal(countLinks(db, { domain, followedBy: VIEWER, shares: true }), 2)
  assert.deepEqual(urls({ by: BOB, shares: true }), ['front', 'posted', 'both'])
  assert.deepEqual(urls({ by: BOB, shares: false }), ['front', 'both'])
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

/** A time on a past UTC day, so that a test can't straddle midnight. Later minutes are newer. */
const onDay = (daysAgo: number, minute: number) => `${ago(daysAgo * 24).slice(0, 10)}T12:${String(minute).padStart(2, '0')}:00.000Z`
const saveAt = (db: Db, did: string, url: string, createdAt: string) =>
  putRecord(db, { did, collection: BOOKMARK, rkey: url }, { subject: `https://example.com/${url}`, createdAt })
const names = (page: ReturnType<typeof friendsFeed>) => page.links.map(({ url }) => url.split('/').at(-1))

test('folds all but an account’s newest three links each day', () => {
  const db = setUp()
  for (let i = 1; i <= 5; i++) saveAt(db, BOB, `b${i}`, onDay(2, i * 2))
  for (let i = 1; i <= 3; i++) saveAt(db, CAROL, `c${i}`, onDay(2, i * 2 + 1))
  saveAt(db, BOB, 'older', onDay(3, 1))
  const feed = friendsFeed(db, VIEWER)
  assert.deepEqual(names(feed), ['b5', 'b4', 'c3', 'b3', 'c2', 'c1', 'older'])
  const folds = feed.links.filter(({ more }) => more)
  assert.deepEqual(folds.map(({ url, more }) => [url.at(-1), more!.did, more!.count]), [['3', BOB, 2]])
  assert.deepEqual(names(foldedLinks(db, VIEWER, folds[0]!.more!)), ['b2', 'b1'])
  assert.deepEqual(foldedLinks(db, CAROL, folds[0]!.more!).links, [], 'only for a viewer who follows the account')
})

test('never folds a link from two followed accounts, or counts it toward the three', () => {
  const db = setUp()
  for (let i = 1; i <= 5; i++) saveAt(db, BOB, `b${i}`, onDay(2, i))
  for (const both of ['b1', 'b5']) saveAt(db, CAROL, both, onDay(2, 0))
  const feed = friendsFeed(db, VIEWER)
  assert.deepEqual(names(feed), ['b5', 'b4', 'b3', 'b2', 'b1'])
  assert.ok(feed.links.every(({ more }) => more === null))
})

test('pages and folds hold every link once, even when new ones arrive between pages', () => {
  const db = setUp()
  const expected = new Set<string>()
  const add = (did: string, url: string, time: string) => { saveAt(db, did, url, time); expected.add(url) }
  for (let day = 2; day < 22; day++) for (let i = 0; i < 5; i++) add(i % 2 ? BOB : CAROL, `${day}-${i}`, onDay(day, i))
  for (let i = 0; i < 59; i++) add(BOB, `busy${i}`, onDay(1, i)) // one fold longer than a page
  // Saves carry the time they were made, so one that arrives now is newer than the first page.
  const seen = new Map<string, number>()
  const count = (urls: (string | undefined)[]) => urls.forEach((url) => seen.set(url!, (seen.get(url!) ?? 0) + 1))
  let cursor: string | undefined
  do {
    const page = friendsFeed(db, VIEWER, cursor)
    count(names(page))
    for (const { more } of page.links) {
      let inFold = more?.after ?? null
      while (inFold) {
        const folded = foldedLinks(db, VIEWER, more!, inFold)
        count(names(folded))
        inFold = folded.cursor
      }
    }
    if (!cursor) {
      const later = new Date(Date.now() + 60_000).toISOString()
      saveAt(db, CAROL, '20-1', later)
      db.prepare('UPDATE save SET indexed_at = ? WHERE created_at = ?').run(later, later)
    }
    cursor = page.cursor ?? undefined
  } while (cursor)
  assert.deepEqual(seen, new Map([...seen.keys()].map((url) => [url, 1])), 'none twice')
  assert.deepEqual(new Set(seen.keys()), expected)
})
