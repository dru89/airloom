import assert from 'node:assert/strict'
import { mock, test, type TestContext } from 'node:test'
import { openAuthDb } from './auth-db.ts'
import { Members } from './members.ts'

const LIMITS = { atOnce: 2, perDay: 2, max: 7 }
const IN = { isMember: true }
const waitUntil = (until: string | null) => ({ isMember: false, until })

/** Begins at noon on 1 January. Each account asks a second after the last. */
function setUp(t: TestContext, limits = LIMITS) {
  mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 1, 12) })
  t.after(() => mock.timers.reset())
  const members = new Members(openAuthDb(':memory:'), limits)
  return {
    members,
    ask: (name: string) => {
      mock.timers.tick(1_000)
      return members.ask(`did:plc:${name}`)
    },
    nextDay: () => {
      mock.timers.tick(86_400_000)
      members.admit()
    },
    joined: () => members.list().filter(({ joined_at }) => joined_at).map(({ did }) => did.slice('did:plc:'.length)).join(''),
  }
}

test('lets the first in at once, then the longest waiting each day, up to the limit', (t) => {
  const { members, ask, nextDay, joined } = setUp(t)
  assert.deepEqual([ask('a'), ask('b')], [IN, IN])
  assert.deepEqual([ask('c'), ask('d'), ask('e')], [waitUntil('2027-01-02'), waitUntil('2027-01-02'), waitUntil('2027-01-03')])
  assert.deepEqual(ask('c'), waitUntil('2027-01-02'), 'asking again keeps the place')
  members.admit()
  assert.equal(joined(), 'ab')
  nextDay()
  assert.equal(joined(), 'abcd')
  assert.deepEqual(ask('c'), IN)
  assert.deepEqual([ask('f'), ask('g')], [waitUntil('2027-01-03'), waitUntil('2027-01-04')])
  assert.deepEqual(ask('h'), waitUntil(null), 'no room for an eighth')
  nextDay()
  nextDay()
  nextDay()
  assert.equal(joined(), 'abcdefg')
})

test('nobody waits on a day with room', (t) => {
  const { ask, nextDay } = setUp(t)
  ask('a')
  ask('b')
  nextDay()
  assert.deepEqual([ask('c'), ask('d'), ask('e')], [IN, IN, waitUntil('2027-01-03')])
})

test('can be paused, let someone in early, and keep someone out', (t) => {
  const { members, ask, nextDay, joined } = setUp(t)
  members.setPaused(true)
  assert.deepEqual([ask('a'), ask('b')], [waitUntil(null), waitUntil(null)])
  members.letIn('did:plc:b')
  members.letIn('did:plc:z')
  assert.deepEqual([ask('b'), ask('z')], [IN, IN])
  members.setPaused(false)
  nextDay()
  assert.equal(joined(), 'abz')

  assert.equal(members.remove('did:plc:a'), true)
  nextDay()
  assert.deepEqual(ask('a'), waitUntil(null))
  assert.equal(members.counts().joined, 2)
  members.letIn('did:plc:a')
  assert.deepEqual(ask('a'), IN)
  assert.equal(members.remove('did:plc:nobody'), false)
  assert.equal(members.forget('did:plc:a'), true)
  assert.equal(members.find('did:plc:a'), undefined)
  assert.equal(members.forget('did:plc:a'), false)
})

test('reports once a day, and only when there is something to say', (t) => {
  const { members, ask, nextDay } = setUp(t, { ...LIMITS, max: 2 })
  assert.equal(members.dailyNews(), null)
  for (const name of ['a', 'b', 'c']) ask(name)
  assert.equal(members.dailyNews(), null, 'already reported today')
  nextDay()
  assert.equal(members.dailyNews(), '2 joined yesterday, 1 waiting, 2 in all. The limit of 2 is reached.')
  assert.equal(members.dailyNews(), null)
})
