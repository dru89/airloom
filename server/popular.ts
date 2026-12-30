import {
  POPULAR_HALF_LIFE_HOURS, POPULAR_LIMIT, POPULAR_MIN_ACCOUNTS, POPULAR_WINDOW_DAYS,
} from './config.ts'
import { COMMENTS_SHOWN, commentFrom } from './comments.ts'
import type { Db } from './db.ts'
import { NOT_HIDDEN } from './hidden.ts'
import type { PopularLink, PopularSaver } from '../shared/api.ts'

const HOUR_MS = 3_600_000

/** A popular link before its savers' pictures are added. */
export interface RankedLink extends Omit<PopularLink, 'savers'> {
  id: number
  savers: Omit<PopularSaver, 'avatarUrl'>[]
}

interface Row {
  link_id: number
  did: string
  handle: string | null
  original_url: string
  page_title: string | null
  page_description: string | null
  saved_at: string
  words: string | null
  relation: PopularSaver['relation']
  saved_by_you: 0 | 1
}

/**
 * Links saved lately by several accounts, ranked toward the most recent. `viewer` decides whose
 * comments show and who is marked as known. `onlyFollowed` counts just the accounts they follow.
 */
export function popularLinks(db: Db, nowMs = Date.now(), viewer: string | null = null, { onlyFollowed = false } = {}): RankedLink[] {
  // One row per account and link: SQLite takes the other columns from the row holding max().
  const rows = db
    .prepare<object, Row>(
      `SELECT link_id, did, handle, original_url, link.page_title, link.page_description, max(saved_at) AS saved_at,
         CASE WHEN ${COMMENTS_SHOWN} THEN saver_note END AS words,
         CASE
           WHEN did = @viewer THEN 'you'
           WHEN did IN (SELECT subject_did FROM follow WHERE follower_did = @viewer) THEN 'followed'
           ELSE 'other'
         END AS relation,
         link_id IN (SELECT link_id FROM visible_save WHERE did = @viewer) AS saved_by_you
       FROM visible_save JOIN link ON link.id = link_id WHERE saved_at > @since AND ${NOT_HIDDEN}
         ${onlyFollowed ? 'AND did IN (SELECT subject_did FROM follow WHERE follower_did = @viewer)' : ''}
       GROUP BY link_id, did ORDER BY saved_at DESC`,
    )
    .all({ since: new Date(nowMs - POPULAR_WINDOW_DAYS * 24 * HOUR_MS).toISOString(), viewer })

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
      savedByYou: saves[0]!.saved_by_you === 1,
      savers: saves.map(({ did, handle, saved_at, relation, words, page_title }) => ({
        did,
        handle,
        savedAt: saved_at,
        relation,
        comment: commentFrom(words, page_title),
      })),
    }))
}

function weight(savedAt: string, nowMs: number): number {
  return 0.5 ** ((nowMs - Date.parse(savedAt)) / HOUR_MS / POPULAR_HALF_LIFE_HOURS)
}
