// The circle is the signed-in accounts and everyone they follow. This keeps their follows and
// shares up to date, apart from saves, which are read from the whole network.
import { setTimeout as sleep } from 'node:timers/promises'
import { l } from '@atproto/lex'
import { type JetstreamConsumer, LexIndexer } from '@bsky/jetstream'
import { ensureAccount, getAccount, setAccountStatus, setIdentity } from './accounts.ts'
import {
  clearFailure, cursorProblem, forEachLimited, inactiveStatus, type ListOptions, listRecords, recordFailure, toRecord, withRetries,
} from './backfill.ts'
import { BACKFILL_CONCURRENCY, FAILURE_CHECK_MS, JETSTREAM_FILTER_CHARS, REBUILD_MAX_WAIT_MS } from './config.ts'
import { CIRCLE_STREAM, currentSeq, saveCursor } from './cursor.ts'
import { type Db, now } from './db.ts'
import { isDeletedIdentity, resolveIdentity } from './identity.ts'
import { isObject, recordTime } from './records.ts'
import { deletePost, POST, pruneShares, putPost, sharesSince } from './shares.ts'
import { followStream } from './stream.ts'

export const FOLLOW = 'app.bsky.graph.follow'

/** New follows tend to come in bursts, so wait for a pause before reading them. */
const SETTLE_MS = 1_000
const RETRY_MS = 60_000
const PRUNE_MS = 3_600_000

// We check the fields we use ourselves, so the stream only needs the names.
const postSchema = l.record('tid', POST, l.object({}))
const followSchema = l.record('tid', FOLLOW, l.object({}))

export class Circle {
  #viewers: () => string[]
  #wake = new AbortController()
  #checkMs: number

  /** `viewers` returns the signed-in accounts. */
  constructor(viewers: () => string[], checkMs = FAILURE_CHECK_MS) {
    this.#viewers = viewers
    this.#checkMs = checkMs
  }

  /** Call when an account signs in or out. */
  changed(): void {
    this.#wake.abort()
  }

  /** Keeps the circle up to date until `signal` aborts. Never throws, since Popular works without it. */
  async run(db: Db, signal: AbortSignal): Promise<void> {
    forgetFailedReads(db)
    const pruning = setInterval(() => pruneShares(db), PRUNE_MS)
    const retrying = setInterval(() => forgetFailedReads(db) && this.changed(), this.#checkMs)
    while (!signal.aborted) {
      this.#wake = new AbortController()
      const interrupted = AbortSignal.any([signal, this.#wake.signal])
      try {
        await this.#follow(db, signal, interrupted)
      } catch (err) {
        if (signal.aborted) break
        console.error('The friends feed stopped updating. Trying again in a minute.', err)
        await sleep(RETRY_MS, undefined, { signal }).catch(() => {})
      }
    }
    clearInterval(pruning)
    clearInterval(retrying)
  }

  async #follow(db: Db, signal: AbortSignal, interrupted: AbortSignal): Promise<void> {
    const viewers = this.#viewers()
    if (viewers.length > 0) {
      if (cursorProblem(db, CIRCLE_STREAM)) await restartCircle(db)
    }
    // The stream is stopped while repos are read, then picks up from before the reading began.
    // That way an old listing never overwrites a newer event.
    await readCircle(db, viewers, signal)
    if (signal.aborted) return
    if (viewers.length === 0) {
      if (!interrupted.aborted) await new Promise((resolve) => interrupted.addEventListener('abort', resolve, { once: true }))
      return
    }
    const outcome = await followStream(db, CIRCLE_STREAM, createCircleIndexer(db, viewers, () => this.changed()), interrupted)
    if (outcome === 'cursor-rejected') await restartCircle(db)
  }
}

/** Forgets everything about the circle, to read it again from the stream's newest event. */
export async function restartCircle(db: Db): Promise<void> {
  const seq = await currentSeq()
  db.transaction(() => {
    for (const table of ['share', 'follow', 'circle_read']) db.prepare(`DELETE FROM ${table}`).run()
    saveCursor(db, CIRCLE_STREAM, seq)
  })()
}

/** Accounts a viewer follows. */
function followedDids(db: Db): string[] {
  return db.prepare<[], string>('SELECT DISTINCT subject_did FROM follow').pluck().all()
}

/** Reads what is missing about the circle, and drops accounts that left it. */
export async function readCircle(db: Db, viewers: string[], signal?: AbortSignal): Promise<void> {
  const list = JSON.stringify(viewers)
  db.transaction(() => {
    db.prepare('DELETE FROM follow WHERE follower_did NOT IN (SELECT value FROM json_each(?))').run(list)
    for (const table of ['circle_read', 'backfill_failure']) {
      db.prepare(`DELETE FROM ${table} WHERE collection = ? AND did NOT IN (SELECT value FROM json_each(?))`).run(FOLLOW, list)
    }
  })()
  await forEachLimited(unread(db, viewers, FOLLOW), BACKFILL_CONCURRENCY, async (did) => {
    if (!signal?.aborted) await readFollows(db, did, signal)
  })

  db.transaction(() => {
    db.prepare('DELETE FROM share WHERE did NOT IN (SELECT subject_did FROM follow)').run()
    for (const table of ['circle_read', 'backfill_failure']) {
      db.prepare(`DELETE FROM ${table} WHERE collection = ? AND did NOT IN (SELECT subject_did FROM follow)`).run(POST)
    }
  })()
  const dids = unread(db, followedDids(db), POST)
  if (dids.length === 0) return
  console.log(`Reading posts from ${dids.length} followed accounts`)
  await forEachLimited(dids, BACKFILL_CONCURRENCY, async (did) => {
    if (!signal?.aborted) await readPosts(db, did, signal)
  })
  if (!signal?.aborted) console.log(`Read them. ${db.prepare('SELECT count(*) FROM share').pluck().get()} links shared`)
}

function unread(db: Db, dids: string[], collection: string): string[] {
  const isRead = db.prepare('SELECT 1 FROM circle_read WHERE did = ? AND collection = ?')
  return dids.filter((did) => !isRead.get(did, collection))
}

/** Makes the next reading of the circle try failures that are due. Returns whether there are any. */
function forgetFailedReads(db: Db): boolean {
  return db
    .prepare('DELETE FROM circle_read WHERE (did, collection) IN (SELECT did, collection FROM backfill_failure WHERE retry_at <= ?)')
    .run(now()).changes > 0
}

function markRead(db: Db, did: string, collection: string): void {
  db.prepare('INSERT OR IGNORE INTO circle_read VALUES (?, ?)').run(did, collection)
}

async function readFollows(db: Db, did: string, signal?: AbortSignal): Promise<void> {
  await readCollection(db, did, FOLLOW, { signal }, (records) => {
    db.prepare('DELETE FROM follow WHERE follower_did = ?').run(did)
    for (const [rkey, value] of records) putFollow(db, did, rkey, value)
  })
}

async function readPosts(db: Db, did: string, signal?: AbortSignal): Promise<void> {
  const since = sharesSince()
  const isOld = (rkey: string, value: unknown) =>
    (recordTime(rkey, isObject(value) ? value.createdAt : undefined) ?? '') < since
  await readCollection(db, did, POST, { signal, isLast: isOld }, (records) => {
    db.prepare('DELETE FROM share WHERE did = ?').run(did)
    for (const [rkey, value] of records) putPost(db, did, rkey, value)
  })
}

/** Reads one collection of a repo. A repo that can't be read is recorded as a failure instead. */
async function readCollection(
  db: Db,
  did: string,
  collection: string,
  options: ListOptions,
  store: (records: [string, unknown][]) => void,
): Promise<void> {
  ensureAccount(db, did)
  let pdsUrl = getAccount(db, did)!.pds_url
  try {
    // After a failure, look again: the account may have moved.
    if (!pdsUrl || db.prepare('SELECT 1 FROM backfill_failure WHERE did = ? AND collection = ?').get(did, collection)) {
      setIdentity(db, did, await withRetries(() => resolveIdentity(did), { maxWaitMs: REBUILD_MAX_WAIT_MS, signal: options.signal }))
      pdsUrl = getAccount(db, did)!.pds_url!
    }
    const records = await listRecords(pdsUrl, did, collection, { maxWaitMs: REBUILD_MAX_WAIT_MS, ...options })
    db.transaction(() => {
      store([...records].map(([rkey, value]) => [rkey, toRecord(value)]))
      clearFailure(db, did, collection)
      markRead(db, did, collection)
    })()
  } catch (err) {
    if (options.signal?.aborted) return // stopped, not failed
    const inactive = isDeletedIdentity(err) ? 'deleted' : pdsUrl ? await inactiveStatus(pdsUrl, did) : null
    if (inactive) {
      setAccountStatus(db, did, inactive)
      clearFailure(db, did, collection)
    } else {
      recordFailure(db, did, collection, err)
    }
    markRead(db, did, collection)
  }
}

function putFollow(db: Db, did: string, rkey: string, record: unknown): string | null {
  const subject = isObject(record) ? record.subject : null
  if (typeof subject !== 'string' || !subject.startsWith('did:')) return null
  db.prepare('INSERT OR REPLACE INTO follow VALUES (?, ?, ?)').run(`at://${did}/${FOLLOW}/${rkey}`, did, subject)
  return subject
}

/** Applies stream events. `onChange` is called when someone joins or leaves the circle. */
export function createCircleIndexer(db: Db, viewerDids: string[], onChange: () => void): JetstreamConsumer {
  const viewers = new Set(viewerDids)
  const followed = new Set(followedDids(db))
  let settling: ReturnType<typeof setTimeout> | undefined
  const changed = () => {
    clearTimeout(settling)
    settling = setTimeout(onChange, SETTLE_MS)
  }
  /** Reads an account's records again, because its events alone are not enough. */
  const readAgain = (did: string) => {
    if (!viewers.has(did) && !followed.has(did)) return
    db.prepare('DELETE FROM circle_read WHERE did = ?').run(did)
    changed()
  }

  const indexer = new LexIndexer({ keyOf: (event) => event.did })
    .commit({
      collection: postSchema,
      validateRecord: false,
      handlers: {
        put: ({ did, rkey, record }) => {
          if (followed.has(did)) putPost(db, did, rkey, record)
        },
        del: ({ did, rkey }) => {
          if (followed.has(did)) deletePost(db, did, rkey)
        },
      },
    })
    .commit({
      collection: followSchema,
      validateRecord: false,
      handlers: {
        put: ({ did, rkey, record }) => {
          if (!viewers.has(did)) return
          const subject = putFollow(db, did, rkey, record)
          if (subject && !followed.has(subject)) changed()
        },
        del: ({ did, uri }) => {
          if (!viewers.has(did)) return
          // The feed drops the account at once. Reading the circle again drops its shares.
          if (db.prepare('DELETE FROM follow WHERE record_uri = ?').run(uri).changes > 0) changed()
        },
      },
    })
    .account(({ did, active }) => {
      if (active) readAgain(did)
    })
    .sync(({ did }) => readAgain(did))

  const dids = [...new Set([...viewers, ...followed])] as `did:plc:${string}`[]
  const filterLength = dids.reduce((sum, did) => sum + `&dids=${encodeURIComponent(did)}`.length, 0)
  return Object.assign(indexer, filterLength <= JETSTREAM_FILTER_CHARS && { dids })
}
