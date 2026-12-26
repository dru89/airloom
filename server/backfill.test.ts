import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withRetries } from './backfill.ts'
import { HttpError } from './guarded-fetch.ts'

const httpError = (status: number, headers = {}) =>
  new HttpError('https://pds.example/xrpc', { status, body: '', headers: new Headers(headers) })

/** Fails with each error in turn, then succeeds. Returns the number of attempts and time taken. */
async function run(errors: Error[], maxWaitMs = 5_000) {
  let attempts = 0
  const startedAt = Date.now()
  const result = await withRetries(async () => {
    const error = errors[attempts++]
    if (error) throw error
    return 'ok'
  }, { delays: [1, 1], maxWaitMs }).catch((err) => err)
  return { attempts, result, ms: Date.now() - startedAt }
}

test('tries three times, then gives up with the last error', async () => {
  assert.deepEqual((await run([httpError(502), new Error('reset')])).result, 'ok')
  const last = new Error('third')
  const { attempts, result } = await run([httpError(502), new Error('reset'), last])
  assert.equal(attempts, 3)
  assert.equal(result, last)
})

test('does not repeat a request the host rejected', async () => {
  assert.equal((await run([httpError(400)])).attempts, 1)
})

test('waits as long as a rate-limited host asks', async () => {
  const { attempts, result, ms } = await run([httpError(429, { 'retry-after': '1' })])
  assert.equal(attempts, 2)
  assert.equal(result, 'ok')
  assert.ok(ms >= 990, `waited ${ms} ms`)
})

test('gives up at once when the host asks for longer than we will wait', async () => {
  const { attempts, ms } = await run([httpError(429, { 'retry-after': '60' })], 10_000)
  assert.equal(attempts, 1)
  assert.ok(ms < 500)
})
