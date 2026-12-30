import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { setAccountStatus } from './accounts.ts'
import { createApp } from './api.ts'
import { createAuth } from './auth.ts'
import { openAuthDb } from './auth-db.ts'
import { ORIGIN, POPULAR_KEEP_MS, SIGNED_OUT_TITLES } from './config.ts'
import { type Db, openIndex } from './db.ts'
import { applyHidden } from './hidden.ts'
import { PageFetcher } from './pages.ts'
import { popularLinks } from './popular.ts'
import { ANNOTATION, BOOKMARK, CARD, putRecord } from './records.ts'
import { Usage } from './usage.ts'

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

function accounts() {
  const authDb = openAuthDb(':memory:')
  return { auth: createAuth(authDb), usage: new Usage(authDb) }
}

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
  const app = createApp({ getDb: () => db, pages, ...accounts() })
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
  const response = await createApp({ getDb: () => db, pages, ...accounts() }).request(`${ORIGIN}/api/popular`)
  const { links, titlesPending } = await response.json()
  assert.deepEqual([links[0].pageTitle, titlesPending], ['Quick', false])
})

test('signed-out visitors can only have so many titles fetched, and are not told to wait for more', async () => {
  const db = openIndex(':memory:')
  for (let i = 0; i < SIGNED_OUT_TITLES.max + 100; i++) {
    putRecord(db, { did: 'did:plc:a', collection: BOOKMARK, rkey: `x${i}` }, { subject: `https://site${i % 4}.example/${i}`, createdAt: '2026-01-01T00:00:00Z' })
  }
  for (const did of ['did:plc:a', 'did:plc:b']) putRecord(db, { did, collection: BOOKMARK, rkey: 'p' }, { subject: 'https://popular.example/', createdAt: new Date().toISOString() })
  let fetches = 0
  const pages = new PageFetcher(async (url) => {
    fetches++
    return { url, status: 200, headers: new Headers({ 'content-type': 'text/html' }), body: '', bytes: Buffer.from('<title>A page</title>') }
  })
  const app = createApp({ getDb: () => db, pages, ...accounts() })
  const read = async (path: string) => (await app.request(ORIGIN + path)).json()
  for (let i = 0; i < 4; i++) assert.equal((await read(`/api/domains/site${i}.example/links`)).links.length, 50)
  assert.equal(fetches, SIGNED_OUT_TITLES.max)
  const { links, titlesPending } = await read('/api/domains/site3.example/links')
  assert.deepEqual([links[0].pageTitle, titlesPending], [null, false])
  assert.equal((await read('/api/popular')).links[0].pageTitle, 'A page', 'Popular always gets its titles')
})

test('signed-out visitors share an answer for a few minutes, until what is hidden or the index changes', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const indexOf = (...links: string[]) => {
    const db = openIndex(':memory:')
    for (const link of links) for (const did of [ALICE, BOB]) save(db, did, link, 1)
    db.prepare("UPDATE link SET fetch_status = 'ok'").run()
    return db
  }
  let db = indexOf('https://example.com/1')
  const { auth, usage } = accounts()
  auth.didFor = (token) => (token ? ALICE : null)
  const app = createApp({ getDb: () => db, pages: new PageFetcher(), auth, usage })
  const read = async (cookie = '') => {
    const { links } = await (await app.request(`${ORIGIN}/api/popular`, { headers: { cookie } })).json()
    return links.map(({ url, savedByYou }: { url: string; savedByYou: boolean }) => [url.at(-1), savedByYou])
  }
  assert.deepEqual(await read(), [['1', false]])
  for (const did of [ALICE, BOB]) save(db, did, 'https://example.com/2', 2)
  db.prepare("UPDATE link SET fetch_status = 'ok'").run()
  assert.deepEqual(await read(), [['1', false]])
  assert.deepEqual(await read('strandline_session=a'), [['1', true], ['2', true]], 'signed-in people get their own')
  assert.deepEqual(await read(), [['1', false]], 'and nobody else gets theirs')
  mock.timers.tick(POPULAR_KEEP_MS)
  assert.deepEqual(await read(), [['1', false], ['2', false]])

  applyHidden(db, [{ kind: 'link', value: 'https://example.com/1' }])
  assert.deepEqual(await read(), [['2', false]])
  db = indexOf('https://example.com/3')
  assert.deepEqual(await read(), [['3', false]])
})

test('Popular’s page has the list inside, but only signed out and with every title', async () => {
  const db = openIndex(':memory:')
  for (const did of [ALICE, BOB]) save(db, did, 'https://example.com/1', 1)
  const title = '</script><script>alert(1)</script> $& <!--'
  let finish = () => {}
  const served = new Promise<void>((resolve) => (finish = resolve))
  const pages = new PageFetcher(async (url) => {
    await served
    return { url, status: 200, headers: new Headers({ 'content-type': 'text/html' }), body: '', bytes: Buffer.from(`<meta property="og:title" content="${title}">`) }
  })
  const { auth, usage } = accounts()
  auth.didFor = (token) => (token ? ALICE : null)
  let index: Db | null = db
  const app = createApp({ getDb: () => index, pages, auth, usage, readPage: async () => '<body><div id="root"></div></body>' })
  const inside = async (path = '/', cookie = '') => {
    const response = await app.request(ORIGIN + path, { headers: { cookie } })
    return { response, json: /^<body><div id="root"><\/div><script type="application\/json" id="popular">([^<]*)<\/script><\/body>$/.exec(await response.text())?.[1] }
  }
  assert.equal((await inside()).json, undefined, 'a title is on its way')
  finish()
  await new Promise((resolve) => setTimeout(resolve, 10))
  const { response, json } = await inside()
  assert.equal(response.headers.get('cache-control'), 'no-cache')
  assert.match(response.headers.get('content-type')!, /^text\/html/)
  assert.deepEqual(JSON.parse(json!), await (await app.request(`${ORIGIN}/api/popular`)).json())
  assert.equal(JSON.parse(json!).links[0].pageTitle, title)
  assert.equal((await inside('/', 'strandline_session=a')).json, undefined)
  assert.equal((await inside('/privacy')).json, undefined)
  index = null
  assert.equal((await inside()).json, undefined)
})

test('the API says so while the index is being rebuilt', async () => {
  const response = await createApp({ getDb: () => null, pages: new PageFetcher(), ...accounts() }).request(`${ORIGIN}/api/popular`)
  assert.equal(response.status, 503)
  assert.equal((await response.json()).error, 'index_not_ready')
})

test('shows comments only from the viewer and accounts they follow', () => {
  const db = openIndex(':memory:')
  for (const [did, hours] of [[ALICE, 1], [BOB, 2], [CAROL, 3]] as const) {
    const rkey = save(db, did, 'https://example.com/noted', hours, CARD)
    const parentCard = { uri: `at://${did}/${CARD}/${rkey}` }
    putRecord(db, { did, collection: CARD, rkey: `n${rkey}` }, { type: 'NOTE', content: { text: `From ${did}` }, parentCard, createdAt: new Date(NOW).toISOString() })
  }
  db.prepare('INSERT INTO follow VALUES (?, ?, ?)').run('at://f', ALICE, BOB)
  const comments = (viewer?: string) => popularLinks(db, NOW, viewer)[0]!.savers.map(({ comment }) => comment)
  assert.deepEqual(comments(ALICE), [`From ${ALICE}`, `From ${BOB}`, null])
  assert.deepEqual(comments(), [null, null, null])
})

test('says which savers the viewer knows, and which links they have saved', () => {
  const db = openIndex(':memory:')
  for (const did of [ALICE, BOB, CAROL]) save(db, did, 'https://example.com/all', 1)
  for (const did of [BOB, CAROL]) save(db, did, 'https://example.com/saved-long-ago', 2)
  save(db, ALICE, 'https://example.com/saved-long-ago', 90 * 24)
  for (const did of [BOB, CAROL]) save(db, did, 'https://example.com/unsaved', 3)
  db.prepare('INSERT INTO follow VALUES (?, ?, ?)').run('at://f', ALICE, BOB)
  const links = popularLinks(db, NOW, ALICE)
  const relations = Object.fromEntries(links[0]!.savers.map(({ did, relation }) => [did, relation]))
  assert.deepEqual(relations, { [ALICE]: 'you', [BOB]: 'followed', [CAROL]: 'other' })
  assert.deepEqual(links.map(({ savedByYou }) => savedByYou), [true, true, false])
  const signedOut = popularLinks(db, NOW)
  assert.ok(signedOut.every(({ savedByYou, savers }) => !savedByYou && savers.every(({ relation }) => relation === 'other')))
})

test('can count only the accounts the viewer follows', () => {
  const db = openIndex(':memory:')
  for (const did of [ALICE, BOB, CAROL]) save(db, did, 'https://example.com/all', 1)
  for (const did of [ALICE, BOB]) save(db, did, 'https://example.com/one-friend', 1)
  for (const [i, did] of [BOB, CAROL].entries()) db.prepare('INSERT INTO follow VALUES (?, ?, ?)').run(`at://f${i}`, ALICE, did)
  const links = popularLinks(db, NOW, ALICE, { onlyFollowed: true })
  assert.deepEqual(links.map(({ url, savers }) => [url, savers.length]), [['https://example.com/all', 2]])
})
