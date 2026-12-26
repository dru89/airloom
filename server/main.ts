import { rebuild, refreshIncompleteIdentities, retryFailures } from './backfill.ts'
import { CURSOR_MAX_AGE_HOURS, INDEX_DB } from './config.ts'
import { loadCursor, SAVES_STREAM } from './cursor.ts'
import { type Db, openIndex, SCHEMA_VERSION } from './db.ts'
import { lockIndex } from './lock.ts'
import { followSaves } from './stream.ts'

function rebuildReason(db: Db): string | null {
  if (db.pragma('user_version', { simple: true }) !== SCHEMA_VERSION) return 'the schema changed'
  const cursor = loadCursor(db, SAVES_STREAM)
  if (!cursor) return 'there is no cursor to resume from'
  const ageHours = (Date.now() - Date.parse(cursor.updated_at)) / 3_600_000
  if (ageHours > CURSOR_MAX_AGE_HOURS) return `the cursor is ${Math.round(ageHours)} hours old`
  return null
}

/** Opens an index the stream can resume from, rebuilding it if needed. */
async function prepareIndex(): Promise<Db> {
  const db = openIndex(INDEX_DB)
  const reason = rebuildReason(db)
  if (reason) {
    console.log(`Rebuilding: ${reason}`)
    db.close()
    return rebuild()
  }
  await retryFailures(db)
  await refreshIncompleteIdentities(db)
  return db
}

async function run(): Promise<void> {
  let db = await prepareIndex()
  let rejections = 0
  while (true) {
    const { seq, updated_at } = loadCursor(db, SAVES_STREAM)!
    console.log(`Following saves from ${seq} (${updated_at}). Press Ctrl-C to stop.`)

    const stop = new AbortController()
    const onSignal = () => stop.abort()
    process.once('SIGINT', onSignal).once('SIGTERM', onSignal)
    const startedAt = Date.now()
    const outcome = await followSaves(db, stop.signal)
    process.off('SIGINT', onSignal).off('SIGTERM', onSignal)

    if (outcome === 'stopped') {
      console.log(`Stopped at ${loadCursor(db, SAVES_STREAM)!.seq}`)
      db.close()
      return
    }
    // One rebuild fixes a stale cursor. A second quick refusal means something else is wrong.
    rejections = Date.now() - startedAt < 60_000 ? rejections + 1 : 1
    if (rejections > 1) throw new Error('Jetstream refused a cursor from a fresh rebuild')
    console.log('Rebuilding: Jetstream could not resume from the cursor')
    db.close()
    db = await rebuild()
  }
}

try {
  lockIndex(INDEX_DB)
  if (process.argv.includes('--rebuild-only')) (await rebuild()).close()
  else await run()
} catch (err) {
  console.error(err)
  process.exitCode = 1
}
