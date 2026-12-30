import assert from 'node:assert/strict'
import { mock, test, type TestContext } from 'node:test'
import { openAuthDb } from './auth-db.ts'
import { SAVES_STREAM, saveCursor } from './cursor.ts'
import { type Db, openIndex } from './db.ts'
import { Members } from './members.ts'
import { createMetrics } from './metrics.ts'
import { Usage } from './usage.ts'

function setUp(t: TestContext) {
  mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 1, 23, 10) })
  t.after(() => mock.timers.reset())
  const authDb = openAuthDb(':memory:')
  return { authDb, usage: new Usage(authDb), members: new Members(authDb) }
}

test('keeps one total a day for each thing, in UTC', (t) => {
  const { usage } = setUp(t)
  usage.count('save')
  usage.count('save')
  mock.timers.tick(3_600_000)
  usage.count('save')
  usage.count('view:domain')
  assert.deepEqual(usage.byDay(30).map(({ day, totals }) => [day, totals.save, totals['view:domain']]), [['2027-01-02', 1, 1], ['2027-01-01', 2, 0]])
  assert.equal(usage.byDay(1).length, 1)
  assert.equal(usage.sinceStart().save, 3)
})

test('a failure to count stops nothing', (t) => {
  const { authDb, usage } = setUp(t)
  const warn = mock.method(console, 'warn', () => {})
  authDb.close()
  usage.count('save')
  assert.equal(warn.mock.callCount(), 1)
  warn.mock.restore()
})

test('publishes health as it is, and usage only once an hour', async (t) => {
  const { usage, members } = setUp(t)
  let db: Db | null = openIndex(':memory:')
  saveCursor(db, SAVES_STREAM, 1)
  const app = createMetrics({ getDb: () => db, usage, members, signedInDids: () => ['did:plc:a'] })
  const read = async () => (await app.request('/metrics')).text()
  usage.count('view:popular')
  members.ask('did:plc:a')

  const first = await read()
  for (const line of [
    '# TYPE strandline_page_views_total counter',
    'strandline_page_views_total{page="popular"} 1',
    'strandline_page_views_total{page="privacy"} 0',
    'strandline_actions_total{action="new_account"} 1',
    'strandline_accounts{state="joined"} 1',
    'strandline_accounts{state="signed_in"} 1',
    'strandline_stream_age_seconds 0',
    'strandline_unreadable_repos 0',
  ]) assert.ok(first.split('\n').includes(line), line)
  assert.doesNotMatch(first, /did:/)

  usage.count('view:popular')
  mock.timers.tick(49 * 60_000)
  const later = await read()
  assert.match(later, /page="popular"} 1\n/)
  assert.match(later, /stream_age_seconds 2940\n/)
  mock.timers.tick(60_000)
  assert.match(await read(), /page="popular"} 2\n/)

  db = null // as during a rebuild
  const rebuilding = await read()
  assert.match(rebuilding, /page="popular"} 2\n/)
  assert.doesNotMatch(rebuilding, /stream_age|unreadable/)
})
