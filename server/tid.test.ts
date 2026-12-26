import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isTidString } from '@atproto/lex'
import { newTid, tidToMs } from './tid.ts'

test('makes valid, increasing record keys that hold the current time', () => {
  const before = Date.now()
  const tids = Array.from({ length: 1_000 }, newTid)
  assert.ok(tids.every((tid) => isTidString(tid)))
  assert.deepEqual(tids.toSorted(), tids)
  assert.equal(new Set(tids).size, tids.length)
  assert.ok(Math.abs(tidToMs(tids[0]!)! - before) < 1_000)
})
