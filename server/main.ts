import { once } from 'node:events'
import { createAdaptorServer } from '@hono/node-server'
import { createApp } from './api.ts'
import { createAuth } from './auth.ts'
import { openAuthDb } from './auth-db.ts'
import { rebuild, rebuildReason, refreshIncompleteIdentities, retryFailures } from './backfill.ts'
import { AUTH_DB, HOST, INDEX_DB, ORIGIN, PORT, WRITE_ALLOWLIST } from './config.ts'
import { loadCursor, SAVES_STREAM } from './cursor.ts'
import { type Db, openIndex } from './db.ts'
import { lockFile } from './lock.ts'
import { PageFetcher } from './pages.ts'
import { followSaves } from './stream.ts'

/** The index the API reads. Null while it is being rebuilt. */
let served: Db | null = null
const pages = new PageFetcher()

async function serveApp() {
  const auth = createAuth(openAuthDb(AUTH_DB))
  const server = createAdaptorServer({ fetch: createApp({ getDb: () => served, pages, auth }).fetch })
  server.listen(PORT, HOST)
  await once(server, 'listening') // rejects if the port is taken
  console.log(`Open ${ORIGIN}`)
  console.log(WRITE_ALLOWLIST.size ? `Can write to ${[...WRITE_ALLOWLIST].join(', ')}` : 'WRITE_ALLOWLIST is empty, so nothing can be saved')
  return server
}

async function replaceIndex(old: Db): Promise<Db> {
  served = null
  pages.reset()
  old.close()
  served = await rebuild()
  return served
}

/** Opens an index the stream can resume from, rebuilding it if needed. */
async function prepareIndex(): Promise<Db> {
  const db = openIndex(INDEX_DB)
  const reason = rebuildReason(db)
  if (reason) {
    console.log(`Rebuilding: ${reason}`)
    return replaceIndex(db)
  }
  served = db
  await retryFailures(db)
  await refreshIncompleteIdentities(db)
  return db
}

async function run(): Promise<void> {
  const server = await serveApp()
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
      server.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
      served = null
      db.close()
      return
    }
    // One rebuild fixes a stale cursor. A second quick refusal means something else is wrong.
    rejections = Date.now() - startedAt < 60_000 ? rejections + 1 : 1
    if (rejections > 1) throw new Error('Jetstream refused a cursor from a fresh rebuild')
    console.log('Rebuilding: Jetstream could not resume from the cursor')
    db = await replaceIndex(db)
  }
}

try {
  lockFile(INDEX_DB)
  if (process.argv.includes('--rebuild-only')) (await rebuild()).close()
  else {
    lockFile(AUTH_DB)
    await run()
  }
} catch (err) {
  console.error(err)
  process.exitCode = 1
}
