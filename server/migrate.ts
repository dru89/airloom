import type { Database } from 'better-sqlite3'

/**
 * A database's whole layout, as the list of SQL steps that builds it. A new file runs all of
 * them and an old one runs the rest, so the two can't drift apart. To change the layout, add a
 * step. Never edit one that has been merged: files that already ran it won't run it again.
 *
 * SQLite refuses to alter a table while a view depends on it, so drop such a view first and
 * create it again in the same step.
 */
export interface Layout {
  /** The version the first step makes. Older ones have been folded into it. */
  first: number
  steps: readonly string[]
}

export const latestVersion = ({ first, steps }: Layout) => first + steps.length - 1
export const versionOf = (db: Database) => db.pragma('user_version', { simple: true }) as number
export const isEmpty = (db: Database) => db.prepare('SELECT count(*) FROM sqlite_schema').pluck().get() === 0

/** Runs the steps this file hasn't had. If one fails, the file is left as it was before any of them. */
export function migrate(db: Database, layout: Layout): void {
  const { first, steps } = layout
  const version = versionOf(db)
  const latest = latestVersion(layout)
  if (version === latest) return
  if (version > latest) {
    throw new Error(`${db.name} was written by a newer version of Strandline (layout ${version}, and this one knows ${latest}). Switch back to that version.`)
  }
  // Otherwise dropping a table to rebuild it would fail wherever rows refer to it. Can't be set in a transaction.
  db.pragma('foreign_keys = OFF')
  try {
    db.transaction(() => {
      for (let next = isEmpty(db) ? first : version + 1; next <= latest; next++) db.exec(steps[next - first]!)
      const broken = db.pragma('foreign_key_check') as unknown[]
      if (broken.length > 0) throw new Error(`Upgrading ${db.name} left ${broken.length} rows pointing at nothing`)
      db.pragma(`user_version = ${latest}`)
    })()
  } finally {
    db.pragma('foreign_keys = ON')
  }
}
