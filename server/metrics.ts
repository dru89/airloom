// What Fly's Prometheus reads every 15 seconds, on a port only Fly can reach.
import { Hono } from 'hono'
import { loadCursor, SAVES_STREAM } from './cursor.ts'
import type { Db } from './db.ts'
import type { Members } from './members.ts'
import { ACTIONS, PAGES, type Usage } from './usage.ts'

const HOUR_MS = 3_600_000

export interface MetricsOptions {
  /** Returns null while the index is being rebuilt. */
  getDb: () => Db | null
  usage: Usage
  members: Members
  signedInDids: () => string[]
}

export function createMetrics({ getDb, usage, members, signedInDids }: MetricsOptions): Hono {
  /**
   * Usage is published once an hour. Read every 15 seconds, live totals would show each visit
   * to a quiet site as it happens, and so what one person did and when.
   */
  let published = { hour: -1, lines: [] as string[] }
  function usageLines(): string[] {
    const hour = Math.floor(Date.now() / HOUR_MS)
    if (hour !== published.hour) {
      const totals = usage.sinceStart()
      const { joined, waiting } = members.counts()
      published = {
        hour,
        lines: [
          ...metric('strandline_page_views_total', 'counter', 'page', PAGES.map((page) => [page, totals[`view:${page}`]])),
          ...metric('strandline_actions_total', 'counter', 'action', ACTIONS.map((action) => [action, totals[action]])),
          ...metric('strandline_accounts', 'gauge', 'state', [['joined', joined], ['waiting', waiting], ['signed_in', signedInDids().length]]),
        ],
      }
    }
    return published.lines
  }

  /** Nothing during a rebuild, which leaves a gap in the graph. */
  function healthLines(): string[] {
    const db = getDb()
    if (!db) return []
    const cursor = loadCursor(db, SAVES_STREAM)
    const unreadable = db.prepare('SELECT count(DISTINCT did) FROM backfill_failure').pluck().get() as number
    return [
      ...(cursor ? gauge('strandline_stream_age_seconds', Math.round((Date.now() - Date.parse(cursor.updated_at)) / 1_000)) : []),
      ...gauge('strandline_unreadable_repos', unreadable),
    ]
  }

  const app = new Hono()
  app.get('/metrics', (c) => c.text(`${[...usageLines(), ...healthLines()].join('\n')}\n`, 200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' }))
  return app
}

const gauge = (name: string, value: number) => [`# TYPE ${name} gauge`, `${name} ${value}`]

function metric(name: string, type: 'counter' | 'gauge', label: string, values: [string, number][]): string[] {
  return [`# TYPE ${name} ${type}`, ...values.map(([of, value]) => `${name}{${label}="${of}"} ${value}`)]
}
