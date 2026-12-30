import { setTimeout as sleep } from 'node:timers/promises'
import { parseRawRecord } from '@bsky/jetstream'
import { ensureAccount, getAccount, setAccountStatus, setIdentity } from './accounts.ts'
import {
  BACKFILL_CONCURRENCY, COLLECTION_MAX_BYTES, CURSOR_MAX_AGE_HOURS, DEFAULT_MAX_WAIT_MS, FAILURE_RETRY_HOURS, FAILURE_RETRY_MAX_HOURS, INDEX_DB,
  REBUILD_MAX_WAIT_MS, REBUILD_ROUND_MS, RELAY_REST_MS, RELAY_URL, REPO_READ_MS, RETRY_DELAYS_MS, RETRY_ROUND_MS,
} from './config.ts'
import { currentSeq, loadCursor, SAVES_STREAM, saveCursor } from './cursor.ts'
import { type Db, deleteIndex, isTooOld, now, openIndex } from './db.ts'
import { fetchJson, HttpError } from './guarded-fetch.ts'
import { isDeletedIdentity, resolveIdentity } from './identity.ts'
import {
  deleteRecord, listRecordUris, putRecord, SAVE_COLLECTIONS, type SaveCollection, type SkipReason,
} from './records.ts'

/** A repo over this many pages of one collection is reported as failed. Stops a PDS paging forever. */
const MAX_PAGES = 1_000

/** Why the stream can't resume from this index, or null if it can. */
export function rebuildReason(db: Db): string | null {
  if (isTooOld(db)) return 'it is too old to upgrade'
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
export async function rebuild({ roundMs = REBUILD_ROUND_MS, readMs }: { roundMs?: number; readMs?: number } = {}): Promise<Db> {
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
  await readRound([...repos], roundMs, async ([did, collections]) => {
    skipped.push(...(await syncRepo(db, did, collections, { maxWaitMs: REBUILD_MAX_WAIT_MS, readMs })))
    if (++done % 200 === 0) console.log(`  ${done} of ${repos.size}`)
  }, ([did, collections]) => {
    for (const collection of collections) recordFailure(db, did, collection, new Error(NOT_REACHED))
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

/** The save collections of each repo that is due another try. */
function dueFailures(db: Db): Map<string, SaveCollection[]> {
  const rows = db
    .prepare<object, { did: string; collection: SaveCollection }>(
      `SELECT did, collection FROM backfill_failure WHERE collection IN (SELECT value FROM json_each(@saves))
       AND did IN (SELECT did FROM backfill_failure WHERE collection IN (SELECT value FROM json_each(@saves)) AND retry_at <= @now)`,
    )
    .all({ saves: JSON.stringify(SAVE_COLLECTIONS), now: now() })
  return new Map([...Map.groupBy(rows, ({ did }) => did)].map(([did, theirs]) => [did, theirs.map(({ collection }) => collection)]))
}

export const hasDueFailures = (db: Db) => dueFailures(db).size > 0

/** Reads repos that are due another try. Don't run it beside the stream: an old listing could overwrite a newer event. */
export async function retryFailures(db: Db, signal?: AbortSignal): Promise<void> {
  const due = dueFailures(db)
  if (due.size === 0) return
  console.log(`Retrying ${due.size} repos that failed before`)
  // Any not reached are still due, so the next round has them.
  await readRound([...due], RETRY_ROUND_MS, async ([did, collections]) => {
    if (!signal?.aborted) await syncRepo(db, did, collections, { signal })
  })
  if (!signal?.aborted) reportFailures(db)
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
  await readRound(dids, RETRY_ROUND_MS, (did) => refreshIdentity(db, did))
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
 * That includes one that takes longer than `readMs`, besides a wait its host asked for.
 * Returns why any records were skipped. Stopped by `signal`, it leaves everything as it was.
 */
export async function syncRepo(
  db: Db,
  did: string,
  collections: readonly SaveCollection[],
  { signal, maxWaitMs = DEFAULT_MAX_WAIT_MS, readMs }: Pick<RetryOptions, 'maxWaitMs' | 'signal'> & { readMs?: number } = {},
): Promise<SkipReason[]> {
  const skipped: SkipReason[] = []
  const limit = timeLimit(maxWaitMs, signal, readMs)
  const options = { maxWaitMs, signal: limit.signal }
  ensureAccount(db, did)
  try {
    setIdentity(db, did, await withRetries(() => resolveIdentity(did), options))
  } catch (err) {
    if (signal?.aborted) return skipped
    if (isDeletedIdentity(err)) setAccountStatus(db, did, 'deleted')
    else for (const collection of collections) recordFailure(db, did, collection, limit.reason(err))
    return skipped
  }
  const pdsUrl = getAccount(db, did)!.pds_url!

  for (const collection of collections) {
    try {
      const before = listRecordUris(db, did, collection)
      const records = await listRecords(pdsUrl, did, collection, options)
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
      if (signal?.aborted) return skipped
      const inactive = await inactiveStatus(pdsUrl, did)
      if (inactive) {
        // Nothing to read, and nothing wrong. The stream says when the account comes back.
        setAccountStatus(db, did, inactive)
        for (const c of collections) clearFailure(db, did, c)
        return skipped
      }
      recordFailure(db, did, collection, limit.reason(err))
    }
  }
  return skipped
}

/** Aborts when `signal` does, or when a repo has had its time. `reason` says so in place of the error that follows. */
export function timeLimit(maxWaitMs: number, signal?: AbortSignal, readMs = REPO_READ_MS) {
  const timeUp = AbortSignal.timeout(readMs + maxWaitMs)
  return {
    signal: signal ? AbortSignal.any([signal, timeUp]) : timeUp,
    reason: (err: unknown) => (timeUp.aborted ? new Error(`Took over ${(readMs + maxWaitMs) / 1_000} seconds to read`) : err),
  }
}

export const NOT_REACHED = 'Not reached before the round of reading ended'

/** Reads several repos at once until the time is up, then hands the rest to `skip`. Those under way may finish. */
export async function readRound<T>(items: T[], roundMs: number, read: (item: T) => Promise<unknown>, skip?: (item: T) => void): Promise<void> {
  const endsAt = Date.now() + roundMs
  await forEachLimited(items, BACKFILL_CONCURRENCY, async (item) => {
    if (Date.now() < endsAt) await read(item)
    else skip?.(item)
  })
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
  /** Stops paging once there are this many. The last page can go over. */
  enough?: number
}

export async function listRecords(
  pdsUrl: string,
  did: string,
  collection: string,
  { isLast = () => false, enough = Infinity, ...retries }: ListOptions = {},
): Promise<Map<string, unknown>> {
  const records = new Map<string, unknown>()
  const prefix = `at://${did}/${collection}/`
  const budget = { bytesLeft: COLLECTION_MAX_BYTES }
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = xrpcUrl(pdsUrl, 'com.atproto.repo.listRecords', { repo: did, collection, limit: '100', cursor })
    retries.signal?.throwIfAborted()
    const body = (await withRetries(() => fetchJson(url, budget), retries)) as { records?: { uri?: unknown; value?: unknown }[]; cursor?: unknown } | null
    if (!Array.isArray(body?.records)) throw new Error('listRecords returned no records array')
    for (const record of body.records) {
      // A PDS speaks only for the repo it was asked about.
      if (typeof record?.uri !== 'string' || !record.uri.startsWith(prefix)) continue
      records.set(record.uri.slice(prefix.length), record.value)
    }
    const last = [...records].at(-1)
    if ((last && isLast(...last)) || records.size >= enough) return records
    if (typeof body.cursor !== 'string' || body.cursor === '' || body.records.length === 0) return records
    if (budget.bytesLeft <= 0) throw new Error(`More than ${COLLECTION_MAX_BYTES / 1_000_000} MB of ${collection}`)
    cursor = body.cursor
  }
  throw new Error(`More than ${MAX_PAGES} pages of ${collection}`)
}

/** What a relay can say about an account, rather than about its own trouble keeping up with it. */
const INACTIVE = ['deactivated', 'deleted', 'suspended', 'takendown']

/**
 * The account's status if it is not active, otherwise null. Asks the relay when its PDS can't say,
 * since a PDS answers the same for a deleted repo and one it never had.
 */
export async function inactiveStatus(pdsUrl: string, did: string): Promise<string | null> {
  const own = await repoStatus(pdsUrl, did)
  if (own) return own.active ? null : (own.status ?? 'inactive')
  const relay = await askRelay(did)
  return relay && !relay.active && relay.status && INACTIVE.includes(relay.status) ? relay.status : null
}

interface RepoStatus {
  active: boolean
  status?: string
}

let relayTurn: Promise<unknown> = Promise.resolve()
let relayRestsUntil = 0

/** Asks the relay one question at a time, so that a batch of failures doesn't look like an attack. */
function askRelay(did: string): Promise<RepoStatus | null> {
  const answer = relayTurn.then(() =>
    Date.now() < relayRestsUntil
      ? null
      : repoStatus(RELAY_URL, did, () => {
          relayRestsUntil = Date.now() + RELAY_REST_MS
        }),
  )
  relayTurn = answer
  return answer
}

/** Null if the service can't say. `onSilence` is called if it didn't answer at all. */
async function repoStatus(service: string, did: string, onSilence?: () => void): Promise<RepoStatus | null> {
  try {
    const { active, status } = (await fetchJson(xrpcUrl(service, 'com.atproto.sync.getRepoStatus', { did }))) as any
    if (typeof active !== 'boolean') return null
    return typeof status === 'string' ? { active, status } : { active }
  } catch (err) {
    if (!(err instanceof HttpError)) onSilence?.()
    return null
  }
}

/** Stores a failure and when to try again, later each time it fails in a row. */
export function recordFailure(db: Db, did: string, collection: string, err: unknown): void {
  const before = db
    .prepare<[string, string], number>('SELECT attempts FROM backfill_failure WHERE did = ? AND collection = ?')
    .pluck()
    .get(did, collection) ?? 0
  const hours = Math.min(FAILURE_RETRY_HOURS * 2 ** before, FAILURE_RETRY_MAX_HOURS)
  const retryAt = new Date(Date.now() + hours * 3_600_000).toISOString()
  db.prepare('INSERT OR REPLACE INTO backfill_failure (did, collection, error, failed_at, attempts, retry_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(did, collection, errorMessage(err), now(), before + 1, retryAt)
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
