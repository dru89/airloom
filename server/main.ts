import { once } from 'node:events'
import { createAdaptorServer } from '@hono/node-server'
import { getConnInfo } from '@hono/node-server/conninfo'
import type { Database } from 'better-sqlite3'
import type { Hono } from 'hono'
import { createApp } from './api.ts'
import { AvatarFetcher } from './avatars.ts'
import { createAuth, signedInDids } from './auth.ts'
import { openAuthDb, openAuthDbReadonly } from './auth-db.ts'
import { rebuild, rebuildReason, refreshIncompleteIdentities, retryFailures } from './backfill.ts'
import { Circle, readCircle, restartCircle } from './circle.ts'
import { AUTH_DB, CAN_WRITE_TO, CLIENT_IP_HEADER, HIDDEN_CHECK_MS, INDEX_DB, LISTEN_HOST, METRICS_PORT, ORIGIN, PORT, SESSION_CHECK_MS } from './config.ts'
import { loadCursor, SAVES_STREAM } from './cursor.ts'
import { type Db, openIndex } from './db.ts'
import { guardedFetch } from './guarded-fetch.ts'
import { applyHidden, HiddenList } from './hidden.ts'
import { lockFile } from './lock.ts'
import { createMetrics } from './metrics.ts'
import { notify } from './notify.ts'
import { PageFetcher } from './pages.ts'
import { followSaves } from './stream.ts'
import { Usage } from './usage.ts'

/** The index the API reads. Null while it is being rebuilt. */
let served: Db | null = null
const pages = new PageFetcher()

async function serveApp(authDb: Database) {
  const auth = createAuth(authDb)
  const circle = new Circle(auth.signedInDids)
  const checkAccounts = () => {
    if (auth.endExpired()) circle.changed()
    auth.members.admit()
    const news = auth.members.dailyNews()
    if (news) void notify(news)
  }
  checkAccounts()
  setInterval(checkAccounts, SESSION_CHECK_MS).unref()
  const usage = new Usage(authDb)
  const app = createApp({
    getDb: () => served,
    pages,
    auth,
    usage,
    avatars: new AvatarFetcher(),
    addressOf: (c) => (CLIENT_IP_HEADER && c.req.header(CLIENT_IP_HEADER)) || getConnInfo(c).remote.address,
    onViewersChanged: () => circle.changed(),
  })
  const servers = [await listen(app, PORT)]
  if (METRICS_PORT !== null) {
    const metrics = createMetrics({ getDb: () => served, usage, members: auth.members, signedInDids: auth.signedInDids })
    servers.push(await listen(metrics, METRICS_PORT))
  }
  console.log(`Open ${ORIGIN}`)
  console.log(CAN_WRITE_TO ? `Can write to ${CAN_WRITE_TO}` : 'WRITE_ALLOWLIST is empty, so nothing can be saved')
  return { servers, circle }
}

async function listen(app: Hono, port: number) {
  const server = createAdaptorServer({ fetch: app.fetch })
  server.listen(port, LISTEN_HOST)
  await once(server, 'listening') // rejects if the port is taken
  return server
}

/** Every index goes through here, so that nothing hidden is ever served. */
function serveIndex(db: Db, hidden: HiddenList): Db {
  applyHidden(db, hidden.list())
  served = db
  return db
}

async function replaceIndex(old: Db, hidden: HiddenList): Promise<Db> {
  served = null
  pages.reset()
  old.close()
  return serveIndex(await rebuild(), hidden)
}

/** Gives an index the stream can resume from, rebuilding this one if needed. */
async function prepareIndex(db: Db, hidden: HiddenList): Promise<Db> {
  const reason = rebuildReason(db)
  if (reason) {
    console.log(`Rebuilding: ${reason}`)
    return replaceIndex(db, hidden)
  }
  serveIndex(db, hidden)
  await retryFailures(db)
  await refreshIncompleteIdentities(db)
  return db
}

async function run(): Promise<void> {
  const opened = openIndex(INDEX_DB) // before serving, so that a failed upgrade stops here
  const authDb = openAuthDb(AUTH_DB)
  const hidden = new HiddenList(authDb)
  const { servers, circle } = await serveApp(authDb)
  setInterval(() => {
    if (served && applyHidden(served, hidden.list())) console.log('What is hidden has changed')
  }, HIDDEN_CHECK_MS).unref()
  let db = await prepareIndex(opened, hidden)
  let rejections = 0
  while (true) {
    const { seq, updated_at } = loadCursor(db, SAVES_STREAM)!
    console.log(`Following saves from ${seq} (${updated_at}). Press Ctrl-C to stop.`)

    const stop = new AbortController()
    const onSignal = () => stop.abort()
    process.once('SIGINT', onSignal).once('SIGTERM', onSignal)
    const startedAt = Date.now()
    const circleStop = new AbortController()
    const circleDone = circle.run(db, circleStop.signal)
    const outcome = await followSaves(db, stop.signal).finally(() => circleStop.abort())
    await circleDone // it writes to the index, which is about to be closed or replaced
    process.off('SIGINT', onSignal).off('SIGTERM', onSignal)

    if (outcome === 'stopped') {
      console.log(`Stopped at ${loadCursor(db, SAVES_STREAM)!.seq}`)
      for (const server of servers) {
        server.close()
        if ('closeAllConnections' in server) server.closeAllConnections()
      }
      served = null
      db.close()
      return
    }
    // One rebuild fixes a stale cursor. A second quick refusal means something else is wrong.
    rejections = Date.now() - startedAt < 60_000 ? rejections + 1 : 1
    if (rejections > 1) throw new Error('Jetstream refused a cursor from a fresh rebuild')
    console.log('Rebuilding: Jetstream could not resume from the cursor')
    db = await replaceIndex(db, hidden)
  }
}

try {
  lockFile(INDEX_DB)
  if (process.argv.includes('--rebuild-only')) {
    const db = await rebuild()
    const authDb = openAuthDbReadonly(AUTH_DB)
    if (authDb) {
      await restartCircle(db)
      await readCircle(db, signedInDids(authDb))
      authDb.close()
    }
    db.close()
  }
  else {
    lockFile(AUTH_DB)
    await run()
  }
  await guardedFetch.close()
} catch (err) {
  console.error(err)
  process.exitCode = 1
}
