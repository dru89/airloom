import { setTimeout as sleep } from 'node:timers/promises'
import { parseRawRecord } from '@bsky/jetstream'
import { ensureAccount, getAccount, setAccountStatus, setIdentity } from './accounts.ts'
import {
  BACKFILL_CONCURRENCY, CURSOR_MAX_AGE_HOURS, DEFAULT_MAX_WAIT_MS, INDEX_DB, REBUILD_MAX_WAIT_MS, RELAY_URL, RETRY_DELAYS_MS,
} from './config.ts'
import { currentSeq, loadCursor, SAVES_STREAM, saveCursor } from './cursor.ts'
import { type Db, deleteIndex, now, openIndex, SCHEMA_VERSION } from './db.ts'
import { fetchJson, HttpError } from './guarded-fetch.ts'
import { isDeletedIdentity, resolveIdentity } from './identity.ts'
import {
  deleteRecord, listRecordUris, putRecord, SAVE_COLLECTIONS, type SaveCollection, type SkipReason,
} from './records.ts'

/** A repo over this many pages of one collection is reported as failed. Stops a PDS paging forever. */
const MAX_PAGES = 1_000

/** Why the stream can't resume from this index, or null if it can. */
export function rebuildReason(db: Db): string | null {
  if (db.pragma('user_version', { simple: true }) !== SCHEMA_VERSION) return 'the schema changed'
  return cursorProblem(db, SAVES_STREAM)
}

/** Why a stream can't resume from its cursor, or null if it can. */
export function cursorProblem(db: Db, stream: string): string | null {
  const cursor = loadCursor(db, stream)
  if (!cursor) return 'there is no cursor to resume from'
  const ageHours = (Date.now() - Date.parse(cursor.updated_at)) / 3_600_000
  if (ageHours > CURSOR_MAX_AGE_HOURS) return `the cursor is ${Math.round(ageHours)} hours old`
  return null
}

/** Deletes index.db and reads every save on the network again. */
export async function rebuild(): Promise<Db> {
  // Take the cursor before listing anything, so the stream covers what changes meanwhile.
  const startedAt = now()
  const seq = await currentSeq()
  const repos = await listSaveRepos()

  // Only now that the network has answered is the old index given up.
  deleteIndex(INDEX_DB)
  const db = openIndex(INDEX_DB)
  console.log(`Reading ${repos.size} repos`)

  let done = 0
  const skipped: SkipReason[] = []
  await forEachLimited([...repos], BACKFILL_CONCURRENCY, async ([did, collections]) => {
    skipped.push(...(await syncRepo(db, did, collections, REBUILD_MAX_WAIT_MS)))
    if (++done % 200 === 0) console.log(`  ${done} of ${repos.size}`)
  })

  // Written last: an index without a cursor is one whose rebuild never finished.
  saveCursor(db, SAVES_STREAM, seq, startedAt)
  const saves = db.prepare('SELECT count(*) FROM save').pluck().get()
  console.log(`Rebuilt with ${saves} saves`)
  for (const [reason, records] of Map.groupBy(skipped, (r) => r)) {
    console.log(`  skipped ${records.length}: ${reason}`)
  }
  reportFailures(db)
  return db
}

export async function retryFailures(db: Db): Promise<void> {
  const failures = db
    .prepare<[], { did: string; collection: string }>('SELECT did, collection FROM backfill_failure')
    .all()
    .filter((row): row is { did: string; collection: SaveCollection } => (SAVE_COLLECTIONS as readonly string[]).includes(row.collection))
  if (failures.length === 0) return
  const byDid = Map.groupBy(failures, (failure) => failure.did)
  console.log(`Retrying ${byDid.size} repos that failed before`)
  await forEachLimited([...byDid], BACKFILL_CONCURRENCY, async ([did, rows]) => {
    await syncRepo(db, did, rows.map((row) => row.collection))
  })
  reportFailures(db)
}

export function reportFailures(db: Db): void {
  const count = db.prepare('SELECT count(DISTINCT did) FROM backfill_failure').pluck().get()
  console.log(`${count} repos could not be read${count ? '. List them with: npm run cli failures' : ''}`)
}

/** Looks up accounts with no verified handle or PDS again, in case the last lookup was unlucky. */
export async function refreshIncompleteIdentities(db: Db): Promise<void> {
  const dids = db
    .prepare<[], string>("SELECT did FROM account WHERE status = 'active' AND (handle IS NULL OR pds_url IS NULL)")
    .pluck()
    .all()
  await forEachLimited(dids, BACKFILL_CONCURRENCY, (did) => refreshIdentity(db, did))
}

export async function refreshIdentity(db: Db, did: string): Promise<void> {
  try {
    setIdentity(db, did, await resolveIdentity(did))
  } catch (err) {
    if (isDeletedIdentity(err)) setAccountStatus(db, did, 'deleted')
    else console.warn(`Could not look up ${did}: ${errorMessage(err)}`)
  }
}

/**
 * Makes the index match a repo for the given collections, including records that are gone.
 * Never throws for a repo that can't be read: it records the failure instead.
 * Returns why any records were skipped.
 */
export async function syncRepo(
  db: Db,
  did: string,
  collections: readonly SaveCollection[],
  maxWaitMs = DEFAULT_MAX_WAIT_MS,
): Promise<SkipReason[]> {
  const skipped: SkipReason[] = []
  ensureAccount(db, did)
  try {
    setIdentity(db, did, await withRetries(() => resolveIdentity(did), { maxWaitMs }))
  } catch (err) {
    if (isDeletedIdentity(err)) setAccountStatus(db, did, 'deleted')
    else for (const collection of collections) recordFailure(db, did, collection, err)
    return skipped
  }
  const pdsUrl = getAccount(db, did)!.pds_url!

  for (const collection of collections) {
    try {
      const before = listRecordUris(db, did, collection)
      const records = await listRecords(pdsUrl, did, collection, { maxWaitMs })
      db.transaction(() => {
        for (const uri of before) {
          const rkey = uri.slice(uri.lastIndexOf('/') + 1)
          if (!records.has(rkey)) deleteRecord(db, { did, collection, rkey })
        }
        for (const [rkey, value] of records) {
          const reason = putRecord(db, { did, collection, rkey }, toRecord(value))
          if (reason) skipped.push(reason)
        }
        clearFailure(db, did, collection)
      })()
    } catch (err) {
      const inactive = await inactiveStatus(pdsUrl, did)
      if (inactive) {
        // Nothing to read, and nothing wrong. The stream says when the account comes back.
        setAccountStatus(db, did, inactive)
        for (const c of collections) clearFailure(db, did, c)
        return skipped
      }
      recordFailure(db, did, collection, err)
    }
  }
  return skipped
}

/** Converts wire JSON as the stream client does. Null, which putRecord skips, if it can't be. */
export function toRecord(value: unknown): unknown {
  try {
    return parseRawRecord(value as Parameters<typeof parseRawRecord>[0])
  } catch {
    return null
  }
}

/** Every repo holding any of the save collections, with the ones it holds. */
async function listSaveRepos(): Promise<Map<string, SaveCollection[]>> {
  const repos = new Map<string, SaveCollection[]>()
  await Promise.all(
    SAVE_COLLECTIONS.map(async (collection) => {
      let cursor: string | undefined
      do {
        const url = xrpcUrl(RELAY_URL, 'com.atproto.sync.listReposByCollection', { collection, limit: '1000', cursor })
        const page = (await withRetries(() => fetchJson(url))) as { repos: { did: string }[]; cursor?: string }
        for (const { did } of page.repos) {
          const collections = repos.get(did)
          if (!collections) repos.set(did, [collection])
          else if (!collections.includes(collection)) collections.push(collection)
        }
        cursor = page.cursor
      } while (cursor)
    }),
  )
  return repos
}

export interface ListOptions extends RetryOptions {
  /** Stops paging after a page whose last record this is true for. The newest come first. */
  isLast?: (rkey: string, value: unknown) => boolean
}

export async function listRecords(
  pdsUrl: string,
  did: string,
  collection: string,
  { isLast = () => false, ...retries }: ListOptions = {},
): Promise<Map<string, unknown>> {
  const records = new Map<string, unknown>()
  const prefix = `at://${did}/${collection}/`
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = xrpcUrl(pdsUrl, 'com.atproto.repo.listRecords', { repo: did, collection, limit: '100', cursor })
    const body = (await withRetries(() => fetchJson(url), retries)) as { records?: { uri?: unknown; value?: unknown }[]; cursor?: unknown } | null
    if (!Array.isArray(body?.records)) throw new Error('listRecords returned no records array')
    for (const record of body.records) {
      // A PDS speaks only for the repo it was asked about.
      if (typeof record?.uri !== 'string' || !record.uri.startsWith(prefix)) continue
      records.set(record.uri.slice(prefix.length), record.value)
    }
    const last = [...records].at(-1)
    if (last && isLast(...last)) return records
    if (typeof body.cursor !== 'string' || body.cursor === '' || body.records.length === 0) return records
    cursor = body.cursor
  }
  throw new Error(`More than ${MAX_PAGES} pages of ${collection}`)
}

/** The account's status if its PDS says it is not active, otherwise null. */
export async function inactiveStatus(pdsUrl: string, did: string): Promise<string | null> {
  try {
    const body = (await fetchJson(xrpcUrl(pdsUrl, 'com.atproto.sync.getRepoStatus', { did }))) as any
    if (body?.active !== false) return null
    return typeof body.status === 'string' ? body.status : 'inactive'
  } catch {
    return null
  }
}

export function recordFailure(db: Db, did: string, collection: string, err: unknown): void {
  db.prepare(
    `INSERT INTO backfill_failure (did, collection, error, failed_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (did, collection) DO UPDATE SET error = excluded.error, failed_at = excluded.failed_at`,
  ).run(did, collection, errorMessage(err), now())
}

export function clearFailure(db: Db, did: string, collection: string): void {
  db.prepare('DELETE FROM backfill_failure WHERE did = ? AND collection = ?').run(did, collection)
}

export interface RetryOptions {
  delays?: number[]
  maxWaitMs?: number
  /** Ends a wait early, by throwing. */
  signal?: AbortSignal
}

export async function withRetries<T>(
  attempt: () => Promise<T>,
  { delays = RETRY_DELAYS_MS, maxWaitMs = DEFAULT_MAX_WAIT_MS, signal }: RetryOptions = {},
): Promise<T> {
  for (const delay of delays) {
    try {
      return await attempt()
    } catch (err) {
      // A host that answers "no such repo" will say so again.
      if (err instanceof HttpError && err.status < 500 && err.status !== 429) throw err
      const retryAfter = err instanceof HttpError ? (err.retryAfterMs ?? 0) : 0
      if (retryAfter > maxWaitMs) throw err
      await sleep(Math.max(delay, retryAfter), undefined, { signal })
    }
  }
  return attempt()
}

export async function forEachLimited<T>(items: T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  const queue = items.values()
  await Promise.all(
    Array.from({ length: limit }, async () => {
      for (const item of queue) await run(item)
    }),
  )
}

function xrpcUrl(service: string, method: string, params: Record<string, string | undefined>): string {
  const url = new URL(`/xrpc/${method}`, service)
  for (const [name, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(name, value)
  return url.href
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message || err.name : String(err)
}
