import { readFileSync, rmSync, writeFileSync } from 'node:fs'

/**
 * Stops two processes from using one database. A rebuild deletes index.db, and two processes
 * refreshing the same OAuth token would end the session.
 */
export function lockFile(path: string): void {
  const lockPath = `${path}.pid`
  try {
    writeFileSync(lockPath, String(process.pid), { flag: 'wx' })
  } catch {
    const pid = Number(readFileSync(lockPath, 'utf8'))
    if (isRunning(pid)) throw new Error(`Strandline is already running on ${path} (process ${pid}). Stop it first, or delete ${lockPath} if that is wrong.`)
    writeFileSync(lockPath, String(process.pid))
  }
  process.on('exit', () => rmSync(lockPath, { force: true }))
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
