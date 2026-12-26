import type { FeedActivity, FeedLink } from '../shared/api.ts'
import { FEED_PAGE_SIZE } from './config.ts'
import type { Db } from './db.ts'
import { FOLLOW } from './circle.ts'
import { POST, sharesSince } from './shares.ts'

/** What the accounts a viewer follows saved and shared. */
const ACTIVITY = `
WITH activity AS (
  SELECT 'save' AS kind, link_id, did, handle, original_url, record_uri, saved_at AS at FROM visible_save
  WHERE did IN (SELECT subject_did FROM follow WHERE follower_did = @viewer)
  UNION ALL
  SELECT 'share', link_id, did, handle, original_url, record_uri, shared_at FROM visible_share
  WHERE did IN (SELECT subject_did FROM follow WHERE follower_did = @viewer) AND shared_at > @since
)`

interface Row {
  kind: 'save' | 'share'
  link_id: number
  did: string
  handle: string | null
  original_url: string
  record_uri: string
  at: string
  page_title: string | null
}

export interface FeedPage {
  links: (FeedLink & { id: number })[]
  cursor: string | null
}

/** Links from followed accounts, the most recently saved or shared first. */
export function friendsFeed(db: Db, viewer: string, cursor?: string): FeedPage {
  const since = sharesSince()
  // A cursor is the time and link of the last entry shown.
  const [time, id] = cursor?.split('|') ?? []
  const page = db
    .prepare<object, { link_id: number; newest: string }>(
      `${ACTIVITY}
       SELECT link_id, max(at) AS newest FROM activity GROUP BY link_id
       HAVING (newest, link_id) < (@time, @id) ORDER BY newest DESC, link_id DESC LIMIT @limit`,
    )
    .all({ viewer, since, time: time ?? '~', id: Number(id) || 0, limit: FEED_PAGE_SIZE + 1 }) // ~ sorts after every time
  const shown = page.slice(0, FEED_PAGE_SIZE)
  const rows = db
    .prepare<object, Row>(
      `${ACTIVITY}
       SELECT activity.*, link.page_title FROM activity JOIN link ON link.id = link_id
       WHERE link_id IN (SELECT value FROM json_each(@ids)) ORDER BY at DESC`,
    )
    .all({ viewer, since, ids: JSON.stringify(shown.map((row) => row.link_id)) })
  const byLink = Map.groupBy(rows, (row) => row.link_id)
  const last = shown.at(-1)
  return {
    links: shown.map(({ link_id }) => {
      const activity = byLink.get(link_id)!
      return { id: link_id, url: activity[0]!.original_url, pageTitle: activity[0]!.page_title, activity: latestPerAccount(activity) }
    }),
    cursor: page.length > shown.length && last ? `${last.newest}|${last.link_id}` : null,
  }
}

/** One save and one share at most from each account, its newest. */
function latestPerAccount(rows: Row[]): FeedActivity[] {
  const latest = new Map<string, Row>()
  for (const row of rows) {
    const key = `${row.kind} ${row.did}`
    if (!latest.has(key)) latest.set(key, row)
  }
  return [...latest.values()].map(({ kind, did, handle, at, record_uri }) => ({
    kind,
    did,
    handle,
    at,
    postUrl: kind === 'share' ? `https://bsky.app/profile/${did}/post/${record_uri.slice(record_uri.lastIndexOf('/') + 1)}` : null,
  }))
}

/** How many followed accounts have been read so far, or null once all of them have. */
export function readingProgress(db: Db, viewer: string): { done: number; total: number } | null {
  const followsRead = db.prepare('SELECT 1 FROM circle_read WHERE did = ? AND collection = ?').get(viewer, FOLLOW)
  if (!followsRead) return { done: 0, total: 0 }
  const { total, done } = db
    .prepare<[string, string], { total: number; done: number }>(
      `SELECT count(DISTINCT subject_did) AS total, count(DISTINCT circle_read.did) AS done
       FROM follow LEFT JOIN circle_read ON circle_read.did = subject_did AND collection = ? WHERE follower_did = ?`,
    )
    .get(POST, viewer)!
  return done < total ? { done, total } : null
}
