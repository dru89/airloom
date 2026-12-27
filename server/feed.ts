import type { FeedActivity, FeedLink } from '../shared/api.ts'
import { FEED_PAGE_SIZE } from './config.ts'
import type { Db } from './db.ts'
import { FOLLOW } from './circle.ts'
import { FROM_DOMAIN } from './domain.ts'
import { POST, sharesSince } from './shares.ts'

export interface LinkFilter {
  /** Only links from accounts this one follows. */
  followedBy?: string
  /** Only links from this account. */
  by?: string
  /** Only links from this host, as it appears in a normalized URL. */
  domain?: string
  /** Count shares too. We only hold them for accounts that signed-in people follow. */
  shares: boolean
}

/** What the accounts in a filter did with the links in it. */
function activitySql({ followedBy, by, domain, shares }: LinkFilter): string {
  const where = [
    followedBy !== undefined && 'did IN (SELECT subject_did FROM follow WHERE follower_did = @followedBy)',
    by !== undefined && 'did = @by',
    domain !== undefined && FROM_DOMAIN,
  ].filter(Boolean)
  const and = (...conditions: string[]) => [...where, ...conditions].join(' AND ') || 'true'
  return `
WITH activity AS (
  SELECT 'save' AS kind, link_id, did, handle, original_url, record_uri, saved_at AS at FROM visible_save
  WHERE ${and()}
  ${shares ? `UNION ALL
  SELECT 'share', link_id, did, handle, original_url, record_uri, shared_at FROM visible_share
  WHERE ${and('shared_at > @since')}` : ''}
)`
}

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
  return listLinks(db, { followedBy: viewer, shares: true }, cursor)
}

export function countLinks(db: Db, filter: LinkFilter): number {
  return db
    .prepare<object, number>(`${activitySql(filter)} SELECT count(DISTINCT link_id) FROM activity`)
    .pluck()
    .get(parameters(filter))!
}

const parameters = ({ shares, ...named }: LinkFilter) => ({ ...named, ...(shares && { since: sharesSince() }) })

/** Links with activity that passes the filter, the most recent first. */
export function listLinks(db: Db, filter: LinkFilter, cursor?: string): FeedPage {
  const withActivity = activitySql(filter)
  // A cursor is the time and link of the last entry shown.
  const [time, id] = cursor?.split('|') ?? []
  const page = db
    .prepare<object, { link_id: number; newest: string }>(
      `${withActivity}
       SELECT link_id, max(at) AS newest FROM activity GROUP BY link_id
       HAVING (newest, link_id) < (@time, @id) ORDER BY newest DESC, link_id DESC LIMIT @limit`,
    )
    .all({ ...parameters(filter), time: time ?? '~', id: Number(id) || 0, limit: FEED_PAGE_SIZE + 1 }) // ~ sorts after every time
  const shown = page.slice(0, FEED_PAGE_SIZE)
  const rows = db
    .prepare<object, Row>(
      `${withActivity}
       SELECT activity.*, link.page_title FROM activity JOIN link ON link.id = link_id
       WHERE link_id IN (SELECT value FROM json_each(@ids)) ORDER BY at DESC`,
    )
    .all({ ...parameters(filter), ids: JSON.stringify(shown.map((row) => row.link_id)) })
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

export function follows(db: Db, viewer: string, did: string): boolean {
  return db.prepare('SELECT 1 FROM follow WHERE follower_did = ? AND subject_did = ?').get(viewer, did) !== undefined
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
