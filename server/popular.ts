import {
  POPULAR_HALF_LIFE_HOURS, POPULAR_LIMIT, POPULAR_MIN_ACCOUNTS, POPULAR_WINDOW_DAYS,
} from './config.ts'
import type { Db } from './db.ts'
import type { PopularLink } from '../shared/api.ts'

const HOUR_MS = 3_600_000

export interface RankedLink extends PopularLink {
  id: number
}

interface Row {
  link_id: number
  did: string
  handle: string | null
  original_url: string
  page_title: string | null
  page_description: string | null
  saved_at: string
}

/** Links saved lately by several accounts, ranked toward the most recent. */
export function popularLinks(db: Db, nowMs = Date.now()): RankedLink[] {
  // One row per account and link: SQLite takes the other columns from the row holding max().
  const rows = db
    .prepare<[string], Row>(
      `SELECT link_id, did, handle, original_url, link.page_title, link.page_description, max(saved_at) AS saved_at
       FROM visible_save JOIN link ON link.id = link_id WHERE saved_at > ?
       GROUP BY link_id, did ORDER BY saved_at DESC`,
    )
    .all(new Date(nowMs - POPULAR_WINDOW_DAYS * 24 * HOUR_MS).toISOString())

  return [...Map.groupBy(rows, (row) => row.link_id)]
    .filter(([, saves]) => saves.length >= POPULAR_MIN_ACCOUNTS)
    .map(([id, saves]) => ({ id, saves, score: saves.reduce((sum, save) => sum + weight(save.saved_at, nowMs), 0) }))
    .toSorted((a, b) => b.score - a.score || a.id - b.id)
    .slice(0, POPULAR_LIMIT)
    .map(({ id, saves }) => ({
      id,
      url: saves[0]!.original_url,
      pageTitle: saves[0]!.page_title,
      pageDescription: saves[0]!.page_description,
      savers: saves.map(({ did, handle, saved_at }) => ({ did, handle, savedAt: saved_at })),
    }))
}

function weight(savedAt: string, nowMs: number): number {
  return 0.5 ** ((nowMs - Date.parse(savedAt)) / HOUR_MS / POPULAR_HALF_LIFE_HOURS)
}
