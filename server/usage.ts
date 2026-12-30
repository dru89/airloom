// How much Strandline is used: one total a day for each thing counted. The totals must never say who.
// Don't add an account, address, tag or link, not even hashed, or a time more exact than the day.
import type { Database } from 'better-sqlite3'

/** Kinds of page. Which domain or account a page was about isn't counted. */
export const PAGES = ['popular', 'saves', 'friends', 'domain', 'account', 'privacy'] as const
export const ACTIONS = ['sign_in', 'new_account', 'save', 'edit', 'remove'] as const
export type Counted = `view:${(typeof PAGES)[number]}` | (typeof ACTIONS)[number]
export const COUNTED: Counted[] = [...PAGES.map((page) => `view:${page}` as const), ...ACTIONS]

export type Totals = Record<Counted, number>

export class Usage {
  #db: Database

  constructor(authDb: Database) {
    this.#db = authDb
  }

  /** Never throws, since what is being counted has already happened. */
  count(what: Counted): void {
    try {
      this.#db
        .prepare('INSERT INTO daily_total VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET total = total + 1')
        .run(new Date().toISOString().slice(0, 10), what)
    } catch (err) {
      console.warn(`Could not count: ${String(err)}`)
    }
  }

  /** Everything counted since the start. */
  sinceStart(): Totals {
    return withZeros(this.#db.prepare<[], Row>('SELECT what, sum(total) AS total FROM daily_total GROUP BY what').all())
  }

  /** The latest days on which anything was counted, the newest first. Days are in UTC. */
  byDay(days: number): { day: string; totals: Totals }[] {
    const list = this.#db.prepare<[number], string>('SELECT DISTINCT day FROM daily_total ORDER BY day DESC LIMIT ?').pluck().all(days)
    const rows = this.#db.prepare<[string], Row>('SELECT what, total FROM daily_total WHERE day = ?')
    return list.map((day) => ({ day, totals: withZeros(rows.all(day)) }))
  }
}

interface Row {
  what: Counted
  total: number
}

function withZeros(rows: Row[]): Totals {
  const found = new Map(rows.map(({ what, total }) => [what, total]))
  return Object.fromEntries(COUNTED.map((what) => [what, found.get(what) ?? 0])) as Totals
}

/**
 * Whether a request is someone opening a page. Browsers say what they want a page for, and most bots
 * don't. Those that drive a real browser usually give their name.
 */
export function isPageView(headers: Headers): boolean {
  return (
    headers.get('sec-fetch-dest') === 'document' &&
    !headers.get('sec-purpose')?.includes('prefetch') &&
    !isNamedBot(headers)
  )
}

/** Whether a request says it comes from a program that reads sites, as honest ones do. Cubot makes phones. */
export const isNamedBot = (headers: Headers) => /(?<!cu)bot|crawl|spider|headless|lighthouse|preview/i.test(headers.get('user-agent') ?? '')
