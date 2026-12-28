import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setAccountStatus } from './accounts.ts'
import { createApp } from './api.ts'
import { createAuth } from './auth.ts'
import { openAuthDb } from './auth-db.ts'
import { ORIGIN } from './config.ts'
import { type Db, openIndex } from './db.ts'
import { PageFetcher } from './pages.ts'
import { popularLinks } from './popular.ts'
import { ANNOTATION, BOOKMARK, CARD, putRecord } from './records.ts'

const [ALICE, BOB, CAROL] = ['a', 'b', 'c'].map((c) => `did:plc:${c.repeat(24)}`) as [string, string, string]
const NOW = Date.now()
let nextKey = 0

/** Saves a link `hours` ago. */
function save(db: Db, did: string, url: string, hours: number, collection: typeof BOOKMARK | typeof CARD = BOOKMARK): string {
  const createdAt = new Date(NOW - hours * 3_600_000).toISOString()
  const rkey = `k${nextKey++}`
  const record = collection === BOOKMARK ? { subject: url, createdAt } : { type: 'URL', content: { url }, createdAt }
  assert.equal(putRecord(db, { did, collection, rkey }, record), null)
  return rkey
}
const urls = (db: Db) => popularLinks(db, NOW).map((link) => link.url)

test('needs two distinct accounts', () => {
  const db = openIndex(':memory:')
  save(db, ALICE, 'https://example.com/alone', 1)
  save(db, ALICE, 'https://example.com/both-formats', 1)
  save(db, ALICE, 'https://example.com/both-formats', 2, CARD)
  save(db, ALICE, 'https://example.com/shared', 1)
  save(db, BOB, 'http://www.example.com/shared/?utm_source=x', 2, CARD)
  const links = popularLinks(db, NOW)
  assert.deepEqual(links.map((link) => link.url), ['https://example.com/shared'])
  assert.deepEqual(links[0]!.savers.map((saver) => saver.did), [ALICE, BOB])
})

test('counts an account once, at its most recent save', () => {
  const db = openIndex(':memory:')
  save(db, ALICE, 'https://example.com/old-url?gclid=1', 100)
  save(db, ALICE, 'https://example.com/old-url', 3, CARD)
  save(db, BOB, 'https://example.com/old-url', 50)
  const [link] = popularLinks(db, NOW)
  assert.equal(link!.savers.length, 2)
  assert.equal(link!.savers[0]!.savedAt, new Date(NOW - 3 * 3_600_000).toISOString())
  assert.equal(link!.url, 'https://example.com/old-url')
})

test('halves the weight of a save every 48 hours', () => {
  const db = openIndex(':memory:')
  // Three saves at 96 hours weigh 0.75. Two at 48 hours weigh 1, and two at 72 weigh 0.71.
  for (const did of [ALICE, BOB, CAROL]) save(db, did, 'https://example.com/three-old', 96)
  for (const did of [ALICE, BOB]) save(db, did, 'https://example.com/two-newer', 48)
  for (const did of [ALICE, BOB]) save(db, did, 'https://example.com/two-between', 72)
  assert.deepEqual(urls(db), ['https://example.com/two-newer', 'https://example.com/three-old', 'https://example.com/two-between'])
})

test('ignores saves outside the window and from inactive accounts', () => {
  const db = openIndex(':memory:')
  save(db, ALICE, 'https://example.com/1', 1)
  save(db, BOB, 'https://example.com/1', 7 * 24 + 1)
  save(db, ALICE, 'https://example.com/2', 1)
  save(db, CAROL, 'https://example.com/2', 1)
  assert.deepEqual(urls(db), ['https://example.com/2'])
  setAccountStatus(db, CAROL, 'deactivated')
  assert.deepEqual(urls(db), [])
})

test('the API never shows a saver’s title, and reports pages still being fetched', async () => {
  const db = openIndex(':memory:')
  const rkey = save(db, ALICE, 'https://example.com/1', 1)
  save(db, BOB, 'https://example.com/1', 1)
  putRecord(db, { did: ALICE, collection: ANNOTATION, rkey }, { subject: `at://${ALICE}/${BOOKMARK}/${rkey}`, title: 'Relabelled' })

  let finish = () => {}
  const served = new Promise<void>((resolve) => (finish = resolve))
  let fetches = 0
  const pages = new PageFetcher(async (url) => {
    fetches++
    await served
    const bytes = Buffer.from('<title>The page</title>')
    return { url, status: 200, headers: new Headers({ 'content-type': 'text/html' }), body: '', bytes }
  })
  const app = createApp({ getDb: () => db, pages, auth: createAuth(openAuthDb(':memory:')) })
  const get = async () => (await app.request(`${ORIGIN}/api/popular`)).json()

  const first = await get()
  assert.equal(first.titlesPending, true)
  assert.equal(first.links[0].pageTitle, null)
  assert.ok(!JSON.stringify(first).includes('Relabelled'))
  await get()
  finish()
  await new Promise((resolve) => setTimeout(resolve, 10))
  const last = await get()
  assert.equal(last.titlesPending, false)
  assert.equal(last.links[0].pageTitle, 'The page')
  assert.equal(fetches, 1, 'a page is fetched once')
})

test('a title that arrives quickly is in the first answer', async () => {
  const db = openIndex(':memory:')
  for (const did of ['did:plc:a', 'did:plc:b']) putRecord(db, { did, collection: BOOKMARK, rkey: 'x' }, { subject: 'https://example.com/quick', createdAt: new Date().toISOString() })
  const pages = new PageFetcher(async (url) => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    return { url, status: 200, headers: new Headers({ 'content-type': 'text/html' }), body: '', bytes: Buffer.from('<title>Quick</title>') }
  })
  const response = await createApp({ getDb: () => db, pages, auth: createAuth(openAuthDb(':memory:')) }).request(`${ORIGIN}/api/popular`)
  const { links, titlesPending } = await response.json()
  assert.deepEqual([links[0].pageTitle, titlesPending], ['Quick', false])
})

test('the API says so while the index is being rebuilt', async () => {
  const response = await createApp({ getDb: () => null, pages: new PageFetcher(), auth: createAuth(openAuthDb(':memory:')) }).request(`${ORIGIN}/api/popular`)
  assert.equal(response.status, 503)
  assert.equal((await response.json()).error, 'index_not_ready')
})
