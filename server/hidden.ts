// What whoever runs the server has hidden from everyone. The list is kept in auth.db, since nobody
// else has it, and copied to the index, where queries can use it.
import type { Database } from 'better-sqlite3'
import type { Db } from './db.ts'

export const HIDDEN_KINDS = ['account', 'domain', 'link'] as const
export type HiddenKind = (typeof HIDDEN_KINDS)[number]

export interface Hidden {
  kind: HiddenKind
  /** A DID, a host as normalized URLs write it, or a normalized URL. */
  value: string
}

export interface HiddenEntry extends Hidden {
  hidden_at: string
  reason: string | null
}

/**
 * SQL that leaves out hidden saves and shares. Every list of what several accounts did needs it. An
 * account's own saves don't: it still sees and edits those.
 */
export const NOT_HIDDEN = `did NOT IN (SELECT value FROM hidden WHERE kind = 'account')
  AND link_id NOT IN (SELECT id FROM link WHERE is_hidden = 1)`

/** The list itself, in auth.db. */
export class HiddenList {
  #db: Database

  constructor(authDb: Database) {
    this.#db = authDb
  }

  list(): HiddenEntry[] {
    return this.#db.prepare<[], HiddenEntry>('SELECT * FROM hidden ORDER BY hidden_at, kind, value').all()
  }

  add({ kind, value }: Hidden, reason: string | null = null): void {
    this.#db
      .prepare('INSERT INTO hidden VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET reason = coalesce(excluded.reason, reason)')
      .run(kind, value, new Date().toISOString(), reason)
  }

  remove({ kind, value }: Hidden): boolean {
    return this.#db.prepare('DELETE FROM hidden WHERE kind = ? AND value = ?').run(kind, value).changes > 0
  }
}

/** Makes an index hide what is on the list and nothing else. Cheap when it already does. */
export function applyHidden(db: Db, list: Hidden[]): boolean {
  if (keyOf(list) === hiddenKey(db)) return false
  db.transaction(() => {
    db.prepare('DELETE FROM hidden').run()
    const insert = db.prepare('INSERT INTO hidden (kind, value) VALUES (?, ?)')
    for (const { kind, value } of list) insert.run(kind, value)
    const isHidden = linkMatcher(list)
    const set = db.prepare('UPDATE link SET is_hidden = ? WHERE id = ?')
    const links = db.prepare<[], { id: number; normalized_url: string; is_hidden: 0 | 1 }>('SELECT id, normalized_url, is_hidden FROM link').all()
    for (const { id, normalized_url, is_hidden } of links) {
      const wanted = isHidden(normalized_url) ? 1 : 0
      if (wanted !== is_hidden) set.run(wanted, id)
    }
  })()
  return true
}

/** Whether a link that is new to the index is hidden. */
export const isHiddenLink = (db: Db, normalizedUrl: string) => linkMatcher(copied(db))(normalizedUrl)

export const isHiddenAccount = (db: Db, did: string) => db.prepare("SELECT 1 FROM hidden WHERE kind = 'account' AND value = ?").get(did) !== undefined

/** Text that changes whenever what an index hides does. */
export const hiddenKey = (db: Db) => keyOf(copied(db))

const keyOf = (list: Hidden[]) => list.map(({ kind, value }) => `${kind} ${value}`).toSorted().join('\n')

const copied = (db: Db) => db.prepare<[], Hidden>('SELECT kind, value FROM hidden').all()

/** Matches normalized URLs. A domain takes its subdomains with it, as whoever has one can make any number of them. */
export function linkMatcher(list: Hidden[]): (normalizedUrl: string) => boolean {
  const links = new Set(list.filter(({ kind }) => kind === 'link').map(({ value }) => value))
  const domains = new Set(list.filter(({ kind }) => kind === 'domain').map(({ value }) => value))
  return (url) => {
    if (links.has(url)) return true
    if (domains.size === 0) return false
    const names = url.match(/^https:\/\/([^/?#:]+)/)?.[1]?.split('.') ?? []
    return names.some((_, i) => domains.has(names.slice(i).join('.')))
  }
}
