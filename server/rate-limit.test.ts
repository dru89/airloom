import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { RateLimit, visitorAt } from './rate-limit.ts'

test('refuses a visitor over the limit until the window ends, and nobody else', (t) => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  t.after(() => mock.timers.reset())
  const limit = new RateLimit(2, 60_000)
  assert.deepEqual([limit.take('a'), limit.take('a')], [null, null])
  mock.timers.tick(20_000)
  assert.equal(limit.take('a'), 40)
  assert.equal(limit.take('b'), null)
  mock.timers.tick(40_000)
  assert.equal(limit.take('a'), null)
})

test('counts an IPv6 network as one visitor, and IPv4 the same however it is written', () => {
  assert.equal(visitorAt('2001:db8:1:2::1'), visitorAt('2001:db8:1:2:ffff::9'))
  assert.notEqual(visitorAt('2001:db8:1:2::1'), visitorAt('2001:db8:1:3::1'))
  assert.equal(visitorAt('::ffff:203.0.113.5'), '203.0.113.5')
  assert.notEqual(visitorAt('203.0.113.5'), visitorAt('203.0.113.6'))
})
