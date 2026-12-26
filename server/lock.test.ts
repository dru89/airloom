import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { lockIndex } from './lock.ts'

test('refuses an index another process is using, and takes over from a dead one', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'airloom-lock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'index.db')

  writeFileSync(`${path}.pid`, String(process.ppid))
  assert.throws(() => lockIndex(path), /already running/)

  // Above the largest process id Linux or macOS hands out.
  writeFileSync(`${path}.pid`, '99999999')
  lockIndex(path)
  assert.equal(readFileSync(`${path}.pid`, 'utf8'), String(process.pid))
})
