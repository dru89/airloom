// Runs backfill and the stream against a made-up network: a relay, PLC and PDS hosts answered
// from a table, and a real WebSocket server standing in for Jetstream.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, mock, test, type TestContext } from 'node:test'
import { WebSocketServer } from 'ws'
import type { Db } from './db.ts'
import type { ByteBudget } from './guarded-fetch.ts'

const ALICE = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const BOB = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'
const RELAY = 'https://relay.example'
const OLDEST_SEQ = 100
const NEWEST_SEQ = 500
const CREATED = '2026-12-01T10:00:00.000Z'

const dir = mkdtempSync(join(tmpdir(), 'strandline-test-'))
const jetstream = new WebSocketServer({
  port: 0,
  host: '127.0.0.1',
  // Jetstream refuses a cursor it no longer has before the WebSocket opens.
  verifyClient: ({ req }, done) => done(cursorOf(req.url) === undefined || cursorOf(req.url)! >= OLDEST_SEQ, 400),
})
await new Promise((resolve) => jetstream.once('listening', resolve))

// config.ts reads these when it is first imported. INDEX_DB matters most: rebuild deletes that file.
process.env.INDEX_DB = join(dir, 'index.db')
process.env.JETSTREAM_URL = `http://127.0.0.1:${(jetstream.address() as AddressInfo).port}`
process.env.RELAY_URL = RELAY
// So nothing that reads config.ts may be imported at the top of this file, or a rebuild here would
// delete the real index.
const { INDEX_DB, REBUILD_MAX_WAIT_MS } = await import('./config.ts')
assert.equal(INDEX_DB, process.env.INDEX_DB, 'config.ts was imported too early')
const realFetch = await import('./guarded-fetch.ts')

/** Handlers by host. Each gets the request URL and returns JSON, or throws. */
let hosts: Record<string, (url: URL) => unknown>
let txtRecords: Record<string, string[][]>
const answer = async (input: string, budget?: ByteBudget) => {
  const url = new URL(input)
  const handler = hosts[url.host]
  if (!handler) throw new Error(`Test network has no ${url.host}`)
  const body = await handler(url)
  if (budget) budget.bytesLeft -= JSON.stringify(body).length
  return body
}
mock.module('./guarded-fetch.ts', {
  exports: {
    ...realFetch,
    fetchJson: answer,
    guardedFetch: async (input: string) => ({ url: input, status: 200, headers: new Headers(), body: await answer(input) }),
  },
})
mock.module('node:dns/promises', {
  exports: {
    Resolver: class {
      async resolveTxt(name: string) {
        if (!txtRecords[name]) throw new Error('ENOTFOUND')
        return txtRecords[name]
      }
    },
  },
})
mock.method(console, 'log', () => {})
mock.method(console, 'warn', () => {})

const { hasDueFailures, rebuild, rebuildReason, recordFailure, refreshIncompleteIdentities, retryFailures, syncRepo } = await import('./backfill.ts')
const { Circle, dropOldFollows, FOLLOW, readCircle } = await import('./circle.ts')
const { CIRCLE_STREAM, loadCursor, SAVES_STREAM, saveCursor } = await import('./cursor.ts')
const { openIndex } = await import('./db.ts')
const { isDeletedIdentity, resolveIdentity } = await import('./identity.ts')
const { ANNOTATION, BOOKMARK, CARD } = await import('./records.ts')
const { POST } = await import('./shares.ts')
const { followSaves } = await import('./stream.ts')

after(() => {
  for (const client of jetstream.clients) client.terminate()
  jetstream.close()
  rmSync(dir, { recursive: true, force: true })
})

type Repo = Record<string, Record<string, unknown>>
let repos: Record<string, Repo>
const bookmark = (subject: string) => ({ $type: BOOKMARK, subject, createdAt: CREATED })

beforeEach(() => {
  jetstream.removeAllListeners('connection')
  txtRecords = { '_atproto.alice.example': [[`did=${ALICE}`]] }
  repos = {
    [ALICE]: {
      [BOOKMARK]: { a1: bookmark('https://example.com/1'), a2: bookmark('https://example.com/2'), a3: bookmark('https://example.com/3') },
      [ANNOTATION]: { a1: { $type: ANNOTATION, subject: `at://${ALICE}/${BOOKMARK}/a1`, title: 'One', createdAt: CREATED } },
    },
    [BOB]: {
      [CARD]: { b1: { $type: CARD, type: 'URL', content: { url: 'https://example.com/1' }, createdAt: CREATED } },
    },
  }
  hosts = {
    'relay.example': (url) => ({
      repos: Object.keys(repos).filter((did) => repos[did]![url.searchParams.get('collection')!]).map((did) => ({ did })),
    }),
    'plc.directory': (url) => didDocument(url.pathname.slice(1)),
    'pds.example': pds,
  }
})

function didDocument(did: string) {
  return {
    id: did,
    alsoKnownAs: [did === ALICE ? 'at://alice.example' : 'at://bob.example'],
    service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.example' }],
  }
}

/** Serves two records a page, so that every repo of three needs a second one. */
function pds(url: URL): unknown {
  const did = url.searchParams.get('repo')!
  const collection = url.searchParams.get('collection')!
  const start = Number(url.searchParams.get('cursor') ?? 0)
  const records = Object.entries(repos[did]?.[collection] ?? {})
  return {
    records: records.slice(start, start + 2).map(([rkey, value]) => ({ uri: `at://${did}/${collection}/${rkey}`, value })),
    cursor: start + 2 < records.length ? String(start + 2) : undefined,
  }
}

/** What the PLC directory answers for a permanently deleted DID, and for one it never had. */
const plcError = (message: string) => new realFetch.HttpError('https://plc.directory/', { status: 404, body: JSON.stringify({ message }), headers: new Headers() })

function httpError(status: number) {
  return new realFetch.HttpError('https://pds.example/', { status, body: '', headers: new Headers() })
}

function cursorOf(url: string | undefined): number | undefined {
  const cursor = new URL(url!, 'http://jetstream').searchParams.get('cursor')
  return cursor === null ? undefined : Number(cursor)
}

const frame = (type: string, payload: object) =>
  JSON.stringify({ $type: 'message', payload: { $type: `network.bsky.jetstream.subscribeEvents#${type}`, ...payload } })
const commitFrame = (seq: number, operation: string, rkey: string, record?: unknown) =>
  frame('commit', {
    seq, did: ALICE, time: CREATED, rev: '3n5jn4iw7lb2p', operation, collection: BOOKMARK, rkey,
    ...(record ? { cid: 'bafyreib', record } : {}),
  })
/** What Jetstream sends a client that asks for the newest event. */
const sendTip = () =>
  jetstream.on('connection', (socket) => socket.send(frame('identity', { seq: NEWEST_SEQ, did: BOB, time: CREATED, identity: { did: BOB } })))

const uris = (db: Db) => db.prepare<[], string>('SELECT record_uri FROM visible_save ORDER BY record_uri').pluck().all()
const failures = (db: Db) => db.prepare<[], string>('SELECT did FROM backfill_failure').pluck().all()
/** Makes every failure due, as if its wait were over. */
const passTime = (db: Db) => db.prepare("UPDATE backfill_failure SET retry_at = ''").run()
const contents = (db: Db) =>
  db.prepare('SELECT record_uri, normalized_url, original_url, saver_title, source, handle, created_at FROM visible_save ORDER BY record_uri').all()

test('a rebuild indexes every repo, and a second one matches it', async () => {
  sendTip()
  const first = await rebuild()
  const before = contents(first)
  assert.deepEqual(uris(first), [
    `at://${ALICE}/${BOOKMARK}/a1`, `at://${ALICE}/${BOOKMARK}/a2`, `at://${ALICE}/${BOOKMARK}/a3`, `at://${BOB}/${CARD}/b1`,
  ])
  assert.equal((before[0] as any).saver_title, 'One')
  assert.equal(loadCursor(first, SAVES_STREAM)!.seq, NEWEST_SEQ)
  assert.equal(rebuildReason(first), null)
  first.prepare("DELETE FROM save WHERE did = ?").run(BOB)
  first.close()

  const second = await rebuild()
  assert.deepEqual(contents(second), before)
  second.close()
})

test('a rebuild keeps the old index when the network does not answer', async () => {
  sendTip()
  ;(await rebuild()).close()
  hosts['relay.example'] = () => { throw httpError(400) }
  await assert.rejects(rebuild())
  const db = openIndex(process.env.INDEX_DB!)
  assert.equal(uris(db).length, 4)
  db.close()
})

test('a rebuild carries on past a repo it cannot read, and a retry clears the failure', async () => {
  sendTip()
  hosts['pds.example'] = (url) => {
    if (url.searchParams.get('repo') === BOB) throw httpError(400)
    if (url.pathname.endsWith('getRepoStatus')) return { active: true }
    return pds(url)
  }
  const db = await rebuild()
  assert.equal(uris(db).length, 3)
  assert.deepEqual(failures(db), [BOB])

  hosts['pds.example'] = pds
  await retryFailures(db)
  assert.equal(uris(db).length, 3, 'not due yet')
  passTime(db)
  await retryFailures(db)
  assert.equal(uris(db).length, 4)
  assert.deepEqual(failures(db), [])
  db.close()
})

test('a rebuild gives up on a host that never finishes or sends too much, and reads the rest', async () => {
  sendTip()
  let pages = 0
  const endless = (filler: string) => async (url: URL) => {
    if (url.pathname.endsWith('getRepoStatus')) return { active: true }
    if (url.searchParams.get('repo') !== BOB) return pds(url)
    await new Promise((resolve) => setTimeout(resolve, 1))
    return { records: [{ uri: `at://${BOB}/${CARD}/b${pages++}`, value: { filler } }], cursor: String(pages) }
  }
  const error = (db: Db) => db.prepare<[], string>('SELECT error FROM backfill_failure').pluck().all()

  hosts['pds.example'] = endless('x'.repeat(5_000_000))
  let db = await rebuild()
  assert.deepEqual([uris(db).length, failures(db), error(db)], [3, [BOB], [`More than 30 MB of ${CARD}`]])
  assert.equal(pages, 6)
  db.close()

  hosts['pds.example'] = endless('')
  // Leaves 100 ms, as the wait a host may ask for comes on top.
  db = await rebuild({ readMs: 100 - REBUILD_MAX_WAIT_MS })
  assert.deepEqual([uris(db).length, failures(db)], [3, [BOB]])
  assert.match(error(db)[0]!, /^Took over 0.1 seconds/)
  db.close()
})

test('a rebuild that runs out of time leaves the rest for later', async () => {
  sendTip()
  const db = await rebuild({ roundMs: 0 })
  assert.equal(rebuildReason(db), null)
  assert.deepEqual([uris(db), new Set(failures(db))], [[], new Set([ALICE, BOB])])
  passTime(db)
  await retryFailures(db)
  assert.deepEqual([uris(db).length, failures(db)], [4, []])
  db.close()
})

test('reading a repo again drops records that are gone', async () => {
  const db = openIndex(':memory:')
  await syncRepo(db, ALICE, [BOOKMARK])
  assert.equal(uris(db).length, 3)
  delete repos[ALICE]![BOOKMARK]!.a2
  await syncRepo(db, ALICE, [BOOKMARK])
  assert.deepEqual(uris(db), [`at://${ALICE}/${BOOKMARK}/a1`, `at://${ALICE}/${BOOKMARK}/a3`])
})

test('a repo that fails partway keeps the records it had', async () => {
  const db = openIndex(':memory:')
  await syncRepo(db, ALICE, [BOOKMARK])
  hosts['pds.example'] = (url) => {
    if (url.searchParams.has('cursor')) throw httpError(400)
    if (url.pathname.endsWith('getRepoStatus')) return { active: true }
    return pds(url)
  }
  await syncRepo(db, ALICE, [BOOKMARK])
  assert.equal(uris(db).length, 3)
  assert.deepEqual(failures(db), [ALICE])
})

test('a PDS cannot add records to another account', async () => {
  const db = openIndex(':memory:')
  hosts['pds.example'] = () => ({ records: [{ uri: `at://${ALICE}/${BOOKMARK}/x`, value: bookmark('https://evil.example') }] })
  await syncRepo(db, BOB, [BOOKMARK])
  assert.deepEqual(uris(db), [])
})

test('an inactive account is hidden rather than reported as a failure', async () => {
  const db = openIndex(':memory:')
  await syncRepo(db, ALICE, [BOOKMARK])
  hosts['pds.example'] = (url) => {
    if (url.pathname.endsWith('getRepoStatus')) return { active: false, status: 'deactivated' }
    throw httpError(400)
  }
  await syncRepo(db, ALICE, [BOOKMARK])
  assert.deepEqual(uris(db), [])
  assert.deepEqual(failures(db), [])
  assert.equal(db.prepare('SELECT count(*) FROM save').pluck().get(), 3)
})

test('asks the relay about a repo its PDS cannot find, and believes only a clear answer', async () => {
  const noRepo = () => { throw httpError(400) }
  /** What is left of Alice's saves and failures after a read that fails. */
  const afterReading = async (relay: () => unknown) => {
    const db = openIndex(':memory:')
    await syncRepo(db, ALICE, [BOOKMARK])
    ;[hosts['pds.example'], hosts['relay.example']] = [noRepo, relay]
    await syncRepo(db, ALICE, [BOOKMARK])
    hosts['pds.example'] = pds
    return { saves: db.prepare('SELECT count(*) FROM save').pluck().get(), shown: uris(db).length, failures: failures(db).length }
  }
  assert.deepEqual(await afterReading(() => ({ active: false, status: 'deleted' })), { saves: 0, shown: 0, failures: 0 })
  assert.deepEqual(await afterReading(() => ({ active: false, status: 'deactivated' })), { saves: 3, shown: 0, failures: 0 })
  const kept = { saves: 3, shown: 3, failures: 1 }
  assert.deepEqual(await afterReading(() => ({ active: true })), kept)
  assert.deepEqual(await afterReading(() => ({ active: false, status: 'desynchronized' })), kept)
  assert.deepEqual(await afterReading(noRepo), kept)
})

test('asks the relay one question at a time, and none for a while once it is silent', async (t) => {
  t.after(() => mock.timers.reset())
  const { inactiveStatus } = await import('./backfill.ts')
  let [running, most, asked, silent] = [0, 0, 0, false]
  hosts['pds.example'] = () => { throw httpError(400) }
  hosts['relay.example'] = async () => {
    asked++
    most = Math.max(most, ++running)
    await new Promise((resolve) => setTimeout(resolve, 2))
    running--
    if (silent) throw new Error('timed out')
    return { active: false, status: 'deleted' }
  }
  const askFive = () => Promise.all(Array.from({ length: 5 }, () => inactiveStatus('https://pds.example', ALICE)))
  assert.deepEqual([await askFive(), asked, most], [Array(5).fill('deleted'), 5, 1])
  silent = true
  assert.deepEqual([await askFive(), asked], [Array(5).fill(null), 6])
  silent = false
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 61_000 })
  assert.deepEqual([await askFive(), asked], [Array(5).fill('deleted'), 11])
})

test('waits longer after each failure in a row, up to a week', () => {
  const db = openIndex(':memory:')
  const waits = Array.from({ length: 10 }, () => {
    recordFailure(db, ALICE, BOOKMARK, new Error('down'))
    const retryAt = db.prepare<[], string>('SELECT retry_at FROM backfill_failure').pluck().get()!
    return Math.round((Date.parse(retryAt) - Date.now()) / 3_600_000)
  })
  assert.deepEqual(waits, [1, 2, 4, 8, 16, 32, 64, 128, 168, 168])
  assert.equal(hasDueFailures(db), false)
})

test('a repo that recovers is read while the server runs, and the stream then resumes', async () => {
  const db = openIndex(':memory:')
  saveCursor(db, SAVES_STREAM, 200)
  recordFailure(db, ALICE, BOOKMARK, new Error('down'))
  const asked: (number | undefined)[] = []
  jetstream.on('connection', (socket, req) => {
    asked.push(cursorOf(req.url))
    if (asked.length === 1) socket.send(commitFrame(201, 'delete', 'a1'))
  })
  const stop = new AbortController()
  const running = followSaves(db, stop.signal, 10)
  await until(() => loadCursor(db, SAVES_STREAM)!.seq === 201)
  assert.deepEqual([uris(db), asked], [[], [200]], 'not due yet')
  passTime(db)
  await until(() => asked.length === 2)
  assert.equal(uris(db).length, 3)
  assert.deepEqual([failures(db), asked[1]], [[], 201])
  stop.abort()
  assert.equal(await running, 'stopped')
})

test('stopping during a retry leaves the failure as it was', async () => {
  const db = openIndex(':memory:')
  recordFailure(db, ALICE, BOOKMARK, new Error('down'))
  passTime(db)
  const row = () => db.prepare('SELECT * FROM backfill_failure').get()
  const before = row()
  const stop = new AbortController()
  hosts['pds.example'] = () => { stop.abort(); throw httpError(502) }
  await retryFailures(db, stop.signal)
  assert.deepEqual(row(), before)
})

test('a handle counts only if it resolves back to the account', async () => {
  assert.equal((await resolveIdentity(ALICE)).handle, 'alice.example')
  txtRecords['_atproto.alice.example'] = [[`did=${BOB}`]]
  assert.equal((await resolveIdentity(ALICE)).handle, null)
  // Without a DNS record, the handle's website is asked.
  txtRecords = {}
  assert.equal((await resolveIdentity(ALICE)).handle, null)
  hosts['alice.example'] = () => `${ALICE}\n`
  assert.equal((await resolveIdentity(ALICE)).handle, 'alice.example')
})

test('knows when an index needs a rebuild', () => {
  const db = openIndex(':memory:')
  assert.match(rebuildReason(db)!, /no cursor/)
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString()
  saveCursor(db, SAVES_STREAM, 1, hoursAgo(35))
  assert.equal(rebuildReason(db), null)
  saveCursor(db, SAVES_STREAM, 1, hoursAgo(37))
  assert.match(rebuildReason(db)!, /37 hours old/)
  saveCursor(db, SAVES_STREAM, 1)
  saveCursor(db, 'saves@another.example', 1)
  db.prepare('DELETE FROM sync_cursor WHERE stream = ?').run(SAVES_STREAM)
  assert.match(rebuildReason(db)!, /no cursor/, 'a cursor from another host does not count')
  saveCursor(db, SAVES_STREAM, 1)
  db.pragma('user_version = 0')
  assert.match(rebuildReason(db)!, /too old/)
})

test('the stream resumes from its cursor, applies events and moves the cursor', async () => {
  const db = openIndex(':memory:')
  saveCursor(db, SAVES_STREAM, 200)
  const asked: (number | undefined)[] = []
  const stop = new AbortController()
  jetstream.on('connection', (socket, req) => {
    asked.push(cursorOf(req.url))
    socket.send(commitFrame(201, 'create', 'a1', bookmark('https://example.com/1')))
    socket.send(commitFrame(202, 'create', 'a2', bookmark('https://example.com/2')))
    socket.send(commitFrame(203, 'delete', 'a1'))
  })
  const running = followSaves(db, stop.signal)
  await until(() => loadCursor(db, SAVES_STREAM)!.seq === 203)
  stop.abort()
  assert.equal(await running, 'stopped')
  assert.deepEqual(asked, [200])
  assert.deepEqual(uris(db), [`at://${ALICE}/${BOOKMARK}/a2`])
})

test('asks for a rebuild when Jetstream no longer has the cursor', async () => {
  const db = openIndex(':memory:')
  saveCursor(db, SAVES_STREAM, OLDEST_SEQ - 1)
  assert.equal(await followSaves(db, AbortSignal.timeout(5_000)), 'cursor-rejected')
})

test('asks for a rebuild when the cursor is beyond the newest event', async () => {
  const db = openIndex(':memory:')
  saveCursor(db, SAVES_STREAM, NEWEST_SEQ + 1)
  jetstream.on('connection', (socket) => socket.send(frame('info', { name: 'FutureCursor' })))
  assert.equal(await followSaves(db, AbortSignal.timeout(5_000)), 'cursor-rejected')
})

const CAROL = 'did:plc:cccccccccccccccccccccccc'
const post = (uri: string, createdAt = new Date().toISOString()) => ({ $type: POST, text: '', createdAt, embed: { external: { uri } } })
const follow = (subject: string) => ({ $type: FOLLOW, subject, createdAt: CREATED })
const circleFrame = (seq: number, did: string, operation: string, collection: string, rkey: string, record?: unknown) =>
  frame('commit', { seq, did, time: CREATED, rev: '3n5jn4iw7lb2p', operation, collection, rkey, ...(record ? { cid: 'bafyreib', record } : {}) })
/** Runs the circle until the returned function or the end of the test stops it. */
function runCircle(t: TestContext, db: Db, viewers: () => string[], checkMs?: number) {
  const stop = new AbortController()
  const circle = new Circle(viewers, checkMs)
  const running = circle.run(db, stop.signal)
  const stopCircle = () => (stop.abort(), running)
  t.after(stopCircle)
  return { circle, stop: stopCircle }
}
const shared = (db: Db) => db.prepare<[], string>('SELECT original_url FROM share ORDER BY original_url').pluck().all()

test('the circle reads follows and posts, then follows changes to both', async (t) => {
  const old = new Date(Date.now() - 31 * 86_400_000).toISOString()
  repos[ALICE]![FOLLOW] = { f1: follow(BOB) }
  // Newest first, as a PDS lists them. The third page must never be asked for.
  repos[BOB]![POST] = {
    p4: post('https://example.com/new'), p3: post('https://bsky.app/x'), p2: post('https://example.com/recent'), p1: post('https://example.com/old', old), p0: post('x', old),
  }
  repos[CAROL] = { [POST]: { p1: post('https://example.com/carol') } }
  const postPages: string[] = []
  hosts['pds.example'] = (url) => {
    if (url.searchParams.get('collection') === POST && url.searchParams.get('repo') === BOB) postPages.push(url.searchParams.get('cursor') ?? '0')
    return pds(url)
  }
  const asked: URL[] = []
  let socket: import('ws').WebSocket | undefined
  jetstream.on('connection', (connected, req) => {
    const url = new URL(req.url!, 'http://jetstream')
    if (!url.searchParams.has('dids')) return connected.send(frame('identity', { seq: NEWEST_SEQ, did: BOB, time: CREATED, identity: { did: BOB } }))
    asked.push(url)
    socket = connected
  })

  const db = openIndex(':memory:')
  let viewers: string[] = []
  const { circle } = runCircle(t, db, () => viewers)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(loadCursor(db, CIRCLE_STREAM), undefined, 'nothing to do until someone signs in')

  viewers = [ALICE]
  circle.changed()
  await until(() => asked.length === 1)
  assert.deepEqual(shared(db), ['https://example.com/new', 'https://example.com/recent'])
  assert.deepEqual(postPages, ['0', '2'])
  assert.equal(asked[0]!.searchParams.get('cursor'), String(NEWEST_SEQ))
  assert.deepEqual(asked[0]!.searchParams.getAll('dids'), [ALICE, BOB])

  // Posts by the followed account count. Posts by the viewer, and follows by others, do not.
  socket!.send(circleFrame(501, BOB, 'create', POST, 'p5', post('https://example.com/live')))
  socket!.send(circleFrame(502, BOB, 'delete', POST, 'p4'))
  socket!.send(circleFrame(503, ALICE, 'create', POST, 'x', post('https://example.com/own')))
  socket!.send(circleFrame(504, BOB, 'create', FOLLOW, 'x', follow(CAROL)))
  await until(() => loadCursor(db, CIRCLE_STREAM)!.seq === 504)
  assert.equal(db.prepare('SELECT count(*) FROM follow').pluck().get(), 1)
  assert.deepEqual(shared(db), ['https://example.com/live', 'https://example.com/recent'])

  // A new follow is read, and the stream resumes where it stopped.
  socket!.send(circleFrame(505, ALICE, 'create', FOLLOW, 'f2', follow(CAROL)))
  await until(() => asked.length === 2)
  assert.ok(shared(db).includes('https://example.com/carol'))
  assert.equal(asked[1]!.searchParams.get('cursor'), '505')
  assert.deepEqual(asked[1]!.searchParams.getAll('dids'), [ALICE, BOB, CAROL])

  // An unfollow drops their shares.
  socket!.send(circleFrame(506, ALICE, 'delete', FOLLOW, 'f1'))
  await until(() => asked.length === 3)
  assert.deepEqual(shared(db), ['https://example.com/carol'])

  // So does signing out.
  viewers = []
  circle.changed()
  await until(() => shared(db).length === 0)
})

test('the circle reads everything again when its cursor is too old, and stops while a host is slow', async (t) => {
  sendTip()
  repos[ALICE]![FOLLOW] = { f1: follow(BOB) }
  repos[BOB]![POST] = { p1: post('https://example.com/now') }
  const db = openIndex(':memory:')
  saveCursor(db, CIRCLE_STREAM, 200, new Date(Date.now() - 37 * 3_600_000).toISOString())
  db.prepare('INSERT INTO circle_read VALUES (?, ?)').run(ALICE, FOLLOW) // read before, so only a restart rereads it
  const first = runCircle(t, db, () => [ALICE])
  await until(() => shared(db).length === 1)
  await first.stop()

  db.prepare('DELETE FROM circle_read').run()
  let waiting = false
  hosts['pds.example'] = () => {
    waiting = true
    throw new realFetch.HttpError('https://pds.example/', { status: 429, body: '', headers: new Headers({ 'retry-after': '200' }) })
  }
  const second = runCircle(t, db, () => [ALICE])
  await until(() => waiting)
  await second.stop()
  assert.deepEqual(failures(db), [], 'stopping is not a failure')
})

test('the circle reads everything again when Jetstream refuses its cursor', async (t) => {
  sendTip()
  repos[ALICE]![FOLLOW] = { f1: follow(BOB) }
  repos[BOB]![POST] = { p1: post('https://example.com/now') }
  const db = openIndex(':memory:')
  saveCursor(db, CIRCLE_STREAM, OLDEST_SEQ - 1)
  db.prepare('INSERT INTO circle_read VALUES (?, ?)').run(ALICE, FOLLOW) // read before, so only a restart rereads it
  runCircle(t, db, () => [ALICE])
  await until(() => shared(db).length === 1)
  assert.equal(loadCursor(db, CIRCLE_STREAM)!.seq, NEWEST_SEQ)
})

test('the circle reads an account again when it returns, or when Jetstream loses track of it', async (t) => {
  repos[ALICE]![FOLLOW] = { f1: follow(BOB) }
  repos[BOB]![POST] = { p1: post('https://example.com/1') }
  const sockets: import('ws').WebSocket[] = []
  jetstream.on('connection', (socket) => sockets.push(socket))
  const db = openIndex(':memory:')
  saveCursor(db, CIRCLE_STREAM, NEWEST_SEQ)
  runCircle(t, db, () => [ALICE])
  await until(() => sockets.length === 1)

  repos[BOB]![POST] = { p2: post('https://example.com/2') }
  sockets[0]!.send(frame('account', { seq: 501, did: BOB, time: CREATED, account: { did: BOB, active: true, seq: 1, time: CREATED } }))
  await until(() => shared(db)[0] === 'https://example.com/2')

  await until(() => sockets.length === 2)
  repos[BOB]![POST] = { p3: post('https://example.com/3') }
  sockets[1]!.send(frame('sync', { seq: 502, did: BOB, time: CREATED, sync: { did: BOB, rev: '3n5jn4iw7lb2p' } }))
  await until(() => shared(db)[0] === 'https://example.com/3')
  assert.equal(shared(db).length, 1)
})

test('the circle puts off accounts it has no time for', async () => {
  repos[ALICE]![FOLLOW] = { f1: follow(BOB) }
  repos[BOB]![POST] = { p1: post('https://example.com/bob') }
  const db = openIndex(':memory:')
  await readCircle(db, [ALICE], undefined, 0)
  assert.deepEqual(db.prepare('SELECT did, collection FROM backfill_failure').all(), [{ did: ALICE, collection: FOLLOW }])
  assert.equal(db.prepare('SELECT count(*) FROM circle_read').pluck().get(), 1)
})

test('keeps only the newest follows of someone who follows a great many', () => {
  const db = openIndex(':memory:')
  const add = db.prepare('INSERT INTO follow VALUES (?, ?, ?)')
  for (const rkey of ['3a', '3c', '3b']) add.run(`at://${ALICE}/${FOLLOW}/${rkey}`, ALICE, `did:plc:${rkey}`)
  add.run(`at://${BOB}/${FOLLOW}/3a`, BOB, 'did:plc:3a')
  dropOldFollows(db, ALICE, 2)
  assert.deepEqual(db.prepare('SELECT subject_did FROM follow WHERE follower_did = ? ORDER BY 1').pluck().all(ALICE), ['did:plc:3b', 'did:plc:3c'])
  assert.equal(db.prepare('SELECT count(*) FROM follow WHERE follower_did = ?').pluck().get(BOB), 1)
})

test('the circle records accounts it can’t read, tries them again when due, and hides inactive ones', async (t) => {
  sendTip()
  repos[ALICE]![FOLLOW] = { f1: follow(BOB), f2: follow(CAROL) }
  repos[BOB]![POST] = { p1: post('https://example.com/bob') }
  hosts['pds.example'] = (url) => {
    if (url.pathname.endsWith('getRepoStatus')) return url.searchParams.get('did') === CAROL ? { active: false, status: 'deactivated' } : { active: true }
    if (url.searchParams.get('collection') === POST) throw httpError(400)
    return pds(url)
  }
  const db = openIndex(':memory:')
  const isRead = () => db.prepare('SELECT count(*) FROM circle_read').pluck().get() === 3
  const first = runCircle(t, db, () => [ALICE])
  await until(isRead)
  await first.stop()
  assert.deepEqual(db.prepare('SELECT did, collection FROM backfill_failure').all(), [{ did: BOB, collection: POST }])
  assert.equal(db.prepare('SELECT status FROM account WHERE did = ?').pluck().get(CAROL), 'deactivated')

  let postsAsked = 0
  hosts['pds.example'] = (url) => {
    if (url.searchParams.get('collection') === POST) postsAsked++
    return pds(url)
  }
  runCircle(t, db, () => [ALICE], 10)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(postsAsked, 0, 'a restart does not bring it forward')
  passTime(db)
  await until(() => shared(db).length === 1)
  assert.equal(db.prepare('SELECT count(*) FROM backfill_failure').pluck().get(), 0)
})

test('forgets a permanently deleted identity, but reports one the directory never had', async () => {
  sendTip()
  let message = `DID not available: ${BOB}`
  hosts['plc.directory'] = (url) => {
    if (url.pathname.slice(1) === BOB) throw plcError(message)
    return didDocument(url.pathname.slice(1))
  }
  let db = await rebuild() // the relay still lists it
  const known = () => db.prepare('SELECT count(*) FROM account WHERE did = ?').pluck().get(BOB)
  assert.deepEqual([known(), failures(db)], [0, []])

  // An index from before it was deleted loses it on the next start.
  db.prepare('INSERT INTO account (did) VALUES (?)').run(BOB)
  await refreshIncompleteIdentities(db)
  assert.equal(known(), 0)
  db.close()

  message = `DID not registered: ${BOB}`
  db = await rebuild()
  assert.equal(known(), 1)
  assert.equal(failures(db).length, 1)
  assert.equal(isDeletedIdentity(httpError(404)), false)
  db.close()
})

test('the circle does not count a followed account with a deleted identity as a failure', async (t) => {
  sendTip()
  repos[ALICE]![FOLLOW] = { f1: follow(CAROL) }
  hosts['plc.directory'] = (url) => {
    if (url.pathname.slice(1) === CAROL) throw plcError(`DID not available: ${CAROL}`)
    return didDocument(url.pathname.slice(1))
  }
  const db = openIndex(':memory:')
  runCircle(t, db, () => [ALICE])
  await until(() => db.prepare('SELECT count(*) FROM circle_read').pluck().get() === 2)
  assert.deepEqual(failures(db), [])
})

test('past the length Jetstream allows, the circle reads everyone and filters here', async () => {
  const db = openIndex(':memory:')
  const { createCircleIndexer } = await import('./circle.ts')
  const add = db.prepare('INSERT INTO follow VALUES (?, ?, ?)')
  const did = (i: number) => `did:plc:${String(i).padStart(24, 'a')}`
  for (let i = 0; i < 150; i++) add.run(`f${i}`, ALICE, did(i))
  assert.equal(createCircleIndexer(db, [ALICE], () => {}).dids!.length, 151)
  for (let i = 150; i < 300; i++) add.run(`f${i}`, ALICE, did(i))
  assert.equal(createCircleIndexer(db, [ALICE], () => {}).dids, undefined)
})

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
