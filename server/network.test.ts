// Runs backfill and the stream against a made-up network: a relay, PLC and PDS hosts answered
// from a table, and a real WebSocket server standing in for Jetstream.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, mock, test } from 'node:test'
import { WebSocketServer } from 'ws'
import * as realFetch from './guarded-fetch.ts'
import type { Db } from './db.ts'

const ALICE = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const BOB = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'
const RELAY = 'https://relay.example'
const OLDEST_SEQ = 100
const NEWEST_SEQ = 500
const CREATED = '2026-12-01T10:00:00.000Z'

const dir = mkdtempSync(join(tmpdir(), 'airloom-test-'))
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

/** Handlers by host. Each gets the request URL and returns JSON, or throws. */
let hosts: Record<string, (url: URL) => unknown>
let txtRecords: Record<string, string[][]>
const answer = async (input: string) => {
  const url = new URL(input)
  const handler = hosts[url.host]
  if (!handler) throw new Error(`Test network has no ${url.host}`)
  return handler(url)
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

const { rebuild, rebuildReason, retryFailures, syncRepo } = await import('./backfill.ts')
const { loadCursor, SAVES_STREAM, saveCursor } = await import('./cursor.ts')
const { openIndex } = await import('./db.ts')
const { resolveIdentity } = await import('./identity.ts')
const { ANNOTATION, BOOKMARK, CARD } = await import('./records.ts')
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
  assert.equal(uris(db).length, 4)
  assert.deepEqual(failures(db), [])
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
  assert.match(rebuildReason(db)!, /schema/)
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

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
