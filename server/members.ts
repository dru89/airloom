// Who may use Strandline. Everyone gets in, in the order they came, at a rate the server can keep up
// with: each new account means reading everyone they follow.
import type { Database } from 'better-sqlite3'
import { MEMBERS_AT_ONCE, MEMBERS_MAX, MEMBERS_PER_DAY } from './config.ts'
import { Usage } from './usage.ts'

const DAY_MS = 86_400_000

export interface Member {
  did: string
  requested_at: string
  joined_at: string | null
  removed_at: string | null
}

export interface MemberLimits {
  /** How many get in without waiting. */
  atOnce: number
  perDay: number
  max: number
}

/** `until` is the day to come back, or null if nobody new is getting in. */
export type Admission = { isMember: true } | { isMember: false; until: string | null }

export class Members {
  #db: Database
  #limits: MemberLimits

  constructor(db: Database, limits: MemberLimits = { atOnce: MEMBERS_AT_ONCE, perDay: MEMBERS_PER_DAY, max: MEMBERS_MAX }) {
    this.#db = db
    this.#limits = limits
  }

  /** Call once an account has proved who it is. Lets it in if there is room, or puts it in the queue. */
  ask(did: string): Admission {
    const { changes } = this.#db.prepare('INSERT OR IGNORE INTO member (did, requested_at) VALUES (?, ?)').run(did, new Date().toISOString())
    if (changes > 0) new Usage(this.#db).count('new_account')
    this.admit()
    const member = this.find(did)!
    if (isIn(member)) return { isMember: true }
    return { isMember: false, until: member.removed_at ? null : this.#expected(member) }
  }

  /** Lets in as many of those waiting as there is room for today, the longest waiting first. */
  admit(): void {
    this.#db.transaction(() => {
      if (this.isPaused()) return
      const { joined, joinedToday } = this.counts()
      const { atOnce, perDay, max } = this.#limits
      const room = Math.min(max - joined, Math.max(atOnce - joined, perDay - joinedToday))
      if (room <= 0) return
      this.#db
        .prepare(
          `UPDATE member SET joined_at = ? WHERE did IN
             (SELECT did FROM member WHERE joined_at IS NULL AND removed_at IS NULL ORDER BY requested_at, did LIMIT ?)`,
        )
        .run(new Date().toISOString(), room)
    })()
  }

  /** The first day there should be room, if nothing changes. Days are in UTC, as in `admit`. */
  #expected(member: Member): string | null {
    const ahead = this.#db
      .prepare('SELECT count(*) FROM member WHERE joined_at IS NULL AND removed_at IS NULL AND (requested_at, did) < (?, ?)')
      .pluck()
      .get(member.requested_at, member.did) as number
    if (this.isPaused() || this.counts().joined + ahead >= this.#limits.max) return null
    return dayOf(Date.now() + DAY_MS * (1 + Math.floor(ahead / this.#limits.perDay)))
  }

  find(did: string): Member | undefined {
    return this.#db.prepare<[string], Member>('SELECT * FROM member WHERE did = ?').get(did)
  }

  list(): Member[] {
    return this.#db.prepare<[], Member>('SELECT * FROM member ORDER BY requested_at, did').all()
  }

  counts(): { joined: number; joinedToday: number; waiting: number } {
    return this.#db
      .prepare<[string], { joined: number; joinedToday: number; waiting: number }>(
        `SELECT count(joined_at) AS joined, count(*) FILTER (WHERE joined_at >= ?) AS joinedToday,
           count(*) FILTER (WHERE joined_at IS NULL) AS waiting
         FROM member WHERE removed_at IS NULL`,
      )
      .get(dayOf(Date.now()))!
  }

  /** Lets an account in whatever the limits say, even one that hasn't asked yet or was removed. */
  letIn(did: string): void {
    const at = new Date().toISOString()
    this.#db
      .prepare(
        `INSERT INTO member (did, requested_at, joined_at) VALUES (?, ?, ?)
         ON CONFLICT (did) DO UPDATE SET joined_at = coalesce(joined_at, excluded.joined_at), removed_at = NULL`,
      )
      .run(did, at, at)
  }

  #signOut(did: string): void {
    for (const table of ['browser_session', 'app_sign_in']) this.#db.prepare(`DELETE FROM ${table} WHERE did = ?`).run(did)
  }

  /** Signs an account out everywhere and keeps it out. The server drops its tokens within the hour. */
  remove(did: string): boolean {
    return this.#db.transaction(() => {
      this.#signOut(did)
      return this.#db.prepare('UPDATE member SET removed_at = ? WHERE did = ?').run(new Date().toISOString(), did).changes > 0
    })()
  }

  /** Deletes what is kept about an account, for someone who asks. It can join again as if it were new. */
  forget(did: string): boolean {
    return this.#db.transaction(() => {
      this.#signOut(did)
      return this.#db.prepare('DELETE FROM member WHERE did = ?').run(did).changes > 0
    })()
  }

  isPaused(): boolean {
    return this.#db.prepare('SELECT paused FROM admission').pluck().get() === 1
  }

  /** While paused, everyone new waits. Members can still sign in. */
  setPaused(paused: boolean): void {
    this.#db.prepare('UPDATE admission SET paused = ?').run(paused ? 1 : 0)
  }

  /** What happened the day before, once a day, or null if there is nothing to say. It names nobody. */
  dailyNews(): string | null {
    const today = dayOf(Date.now())
    const yesterday = dayOf(Date.now() - DAY_MS)
    if (this.#db.prepare('UPDATE admission SET reported_on = ? WHERE reported_on IS NOT ?').run(today, today).changes === 0) return null
    const { joined, waiting } = this.counts()
    const lately = this.#db
      .prepare('SELECT count(*) FROM member WHERE joined_at >= ? AND joined_at < ?')
      .pluck()
      .get(yesterday, today) as number
    if (lately === 0 && waiting === 0) return null
    const full = joined >= this.#limits.max ? ` The limit of ${this.#limits.max} is reached.` : ''
    return `${lately} joined yesterday, ${waiting} waiting, ${joined} in all.${full}${this.isPaused() ? ' New accounts are paused.' : ''}`
  }
}

export const isIn = ({ joined_at, removed_at }: Member) => joined_at !== null && removed_at === null

function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}
