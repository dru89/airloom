import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RawEvent } from '@bsky/jetstream'
import { getAccount } from './accounts.ts'
import { type Db, openIndex } from './db.ts'
import { BOOKMARK, putRecord } from './records.ts'
import { createIndexer } from './stream.ts'

const ALICE = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const STRANGER = 'did:plc:ssssssssssssssssssssssss'
const RKEY = '3n5jn4iw7lb2p'
const record = { $type: BOOKMARK, subject: 'https://example.com/a', createdAt: '2026-12-01T10:00:00.000Z' }

/** Runs events through the indexer and reports which network reads it asked for. */
async function apply(db: Db, ...events: object[]): Promise<string[]> {
  const calls: string[] = []
  const indexer = createIndexer(db, {
    refreshIdentity: async (_db, did) => void calls.push(`identity ${did}`),
    syncRepo: async (_db, did) => {
      calls.push(`sync ${did}`)
      return []
    },
  })
  const acked: number[] = []
  const batch = events.map((event, seq) => ({ seq, time: record.createdAt, ...event })) as RawEvent[]
  async function* stream() {
    yield { events: batch, lastCursor: batch.length }
  }
  await indexer.run(stream(), { ack: ({ seq }) => acked.push(seq) })
  assert.equal(acked.length, events.length, 'every event is acknowledged')
  return calls
}

const commit = (operation: string, value?: unknown, did = ALICE) => ({
  did,
  kind: 'commit',
  commit: { operation, collection: BOOKMARK, rkey: RKEY, rev: RKEY, cid: 'bafy', record: value },
})
const account = (did: string, active: boolean, status?: string) => ({ did, kind: 'account', account: { did, active, status } })
const count = (db: Db) => db.prepare('SELECT count(*) FROM visible_save').pluck().get()

function withSave(): Db {
  const db = openIndex(':memory:')
  putRecord(db, { did: ALICE, collection: BOOKMARK, rkey: RKEY }, record)
  return db
}

test('a create indexes the save and looks up a new account once', async () => {
  const db = openIndex(':memory:')
  assert.deepEqual(await apply(db, commit('create', record), commit('update', record)), [`identity ${ALICE}`])
  assert.equal(count(db), 1)
})

test('a delete removes the save, and replaying both ends the same way', async () => {
  const db = openIndex(':memory:')
  await apply(db, commit('create', record), commit('delete'))
  assert.equal(count(db), 0)
  await apply(db, commit('create', record), commit('delete'))
  assert.equal(count(db), 0)
})

test('an update the client cannot decode removes the save', async () => {
  const db = withSave()
  await apply(db, commit('update', { subject: 'no $type' }))
  assert.equal(count(db), 0)
})

test('a skipped record does not create an account', async () => {
  const db = openIndex(':memory:')
  assert.deepEqual(await apply(db, commit('create', { ...record, subject: 'ftp://example.com' })), [])
  assert.equal(getAccount(db, ALICE), undefined)
})

test('ignores identity, account and sync events for accounts we do not know', async () => {
  const db = withSave()
  const calls = await apply(
    db,
    { did: STRANGER, kind: 'identity', identity: { did: STRANGER } },
    account(STRANGER, false, 'deactivated'),
    { did: STRANGER, kind: 'sync', sync: { did: STRANGER, rev: RKEY } },
  )
  assert.deepEqual(calls, [])
  assert.equal(getAccount(db, STRANGER), undefined)
})

test('refreshes identity and resyncs a repo for accounts we know', async () => {
  const calls = await apply(
    withSave(),
    { did: ALICE, kind: 'identity', identity: { did: ALICE } },
    { did: ALICE, kind: 'sync', sync: { did: ALICE, rev: RKEY } },
  )
  assert.deepEqual(calls, [`identity ${ALICE}`, `sync ${ALICE}`])
})

test('hides a deactivated account, then shows and rereads it on return', async () => {
  const db = withSave()
  assert.deepEqual(await apply(db, account(ALICE, false, 'deactivated')), [])
  assert.equal(count(db), 0)
  assert.deepEqual(await apply(db, account(ALICE, true)), [`sync ${ALICE}`])
  assert.equal(count(db), 1)
})

test('removes a deleted account', async () => {
  const db = withSave()
  await apply(db, account(ALICE, false, 'deleted'))
  assert.equal(db.prepare('SELECT count(*) FROM save').pluck().get(), 0)
})
