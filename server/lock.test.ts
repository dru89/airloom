import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { lockFile } from './lock.ts'

test('refuses an index another process is using, and takes over once it is killed', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'strandline-lock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'index.db')

  const script = `import { lockFile } from ${JSON.stringify(new URL('./lock.ts', import.meta.url).href)}
    lockFile(${JSON.stringify(path)}); console.log('locked'); setInterval(() => {}, 1000)`
  const other = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => other.kill('SIGKILL'))
  await once(other.stdout, 'data')
  assert.throws(() => lockFile(path), /already running/)

  other.kill('SIGKILL') // so that it can't tidy up
  await once(other, 'exit')
  lockFile(path)
  assert.throws(() => lockFile(path), /already running/)
})
