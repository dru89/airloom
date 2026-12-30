import Database from 'better-sqlite3'

/** Kept so that they aren't closed as garbage, which would let go of the lock. */
const held: Database.Database[] = []

/**
 * Stops two processes from using one database. A rebuild deletes index.db, and two processes
 * refreshing the same OAuth token would end the session. SQLite's own lock on an empty file beside
 * it is used because the system lets go of it however the process ends. A file naming the process
 * would outlive a crash, and by then its number can belong to another process.
 */
export function lockFile(path: string): void {
  const lock = new Database(`${path}.lock`, { timeout: 0 })
  try {
    lock.exec('BEGIN EXCLUSIVE')
  } catch (err) {
    lock.close()
    if (err instanceof Database.SqliteError && err.code.startsWith('SQLITE_BUSY')) throw new Error(`Strandline is already running on ${path}. Stop it first.`, { cause: err })
    throw err
  }
  held.push(lock)
}
