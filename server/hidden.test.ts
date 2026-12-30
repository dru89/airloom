import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openAuthDb } from './auth-db.ts'
import { openIndex } from './db.ts'
import { countLinks, friendsFeed, listLinks } from './feed.ts'
import { applyHidden, type Hidden, HiddenList, linkMatcher } from './hidden.ts'
import { popularLinks } from './popular.ts'
import { BOOKMARK, putRecord } from './records.ts'
import { listSaves } from './saves.ts'

const [ALICE, BOB, CAROL] = ['a', 'b', 'c'].map((letter) => `did:plc:${letter.repeat(24)}`) as [string, string, string]

function setUp() {
  const db = openIndex(':memory:')
  let next = 0
  const save = (did: string, url: string) =>
    putRecord(db, { did, collection: BOOKMARK, rkey: `s${next++}` }, { subject: url, createdAt: new Date(Date.now() - 60_000).toISOString() })
  for (const did of [ALICE, BOB]) {
    for (const url of ['https://good.example/1', 'https://spam.example/1', 'https://www.sub.spam.example/2']) save(did, url)
  }
  db.prepare('INSERT INTO follow VALUES (?, ?, ?)').run('at://f', CAROL, ALICE)
  return { db, save, popular: () => popularLinks(db).map(({ url }) => url).toSorted() }
}

test('a hidden domain or link is gone from every shared list, and comes back', () => {
  const { db, save, popular } = setUp()
  assert.equal(popular().length, 3)
  const domain: Hidden = { kind: 'domain', value: 'spam.example' }
  assert.equal(applyHidden(db, [domain]), true)
  assert.equal(applyHidden(db, [domain]), false, 'nothing to do')
  save(ALICE, 'https://spam.example/new')
  save(BOB, 'https://spam.example/new')
  assert.deepEqual(popular(), ['https://good.example/1'])
  assert.equal(countLinks(db, { domain: 'spam.example', shares: false }), 0)
  assert.deepEqual(friendsFeed(db, CAROL).links.map(({ url }) => url), ['https://good.example/1'])
  assert.deepEqual(listLinks(db, { by: ALICE, shares: false }).links.map(({ url }) => url), ['https://good.example/1'])
  assert.equal(listSaves(db, ALICE).saves.length, 4, 'its saver still has it')

  applyHidden(db, [{ kind: 'link', value: 'https://good.example/1' }])
  assert.deepEqual(popular(), ['https://spam.example/1', 'https://spam.example/new', 'https://www.sub.spam.example/2'])
})

test('a hidden account is shown nowhere, and doesn’t count toward Popular', () => {
  const { db, save, popular } = setUp()
  applyHidden(db, [{ kind: 'account', value: BOB }])
  assert.deepEqual(popular(), [])
  save(CAROL, 'https://good.example/1')
  const [link] = popularLinks(db)
  assert.deepEqual(link!.savers.map(({ did }) => did).toSorted(), [ALICE, CAROL])
  assert.deepEqual(listLinks(db, { by: BOB, shares: false }).links, [])
  assert.equal(listSaves(db, BOB).saves.length, 3)
})

test('a new index hides what the old one did', () => {
  const list = new HiddenList(openAuthDb(':memory:'))
  list.add({ kind: 'domain', value: 'spam.example' }, 'Spam')
  list.add({ kind: 'domain', value: 'spam.example' })
  assert.deepEqual(list.list().map(({ kind, value, reason }) => [kind, value, reason]), [['domain', 'spam.example', 'Spam']])
  const { db, popular } = setUp() // as after a rebuild
  applyHidden(db, list.list())
  assert.deepEqual(popular(), ['https://good.example/1'])
  assert.equal(list.remove({ kind: 'domain', value: 'spam.example' }), true)
  assert.equal(list.remove({ kind: 'domain', value: 'spam.example' }), false)
})

test('matches a domain and its subdomains, and no look-alikes', () => {
  const isHidden = linkMatcher([{ kind: 'domain', value: 'spam.example' }])
  for (const url of ['https://spam.example', 'https://spam.example/a', 'https://spam.example:8080/a', 'https://a.b.spam.example?q']) assert.ok(isHidden(url), url)
  for (const url of ['https://notspam.example/', 'https://spam.example.com/', 'https://other.net/https://spam.example/', 'https://example/']) assert.ok(!isHidden(url), url)
})
