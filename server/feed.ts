import type { FeedActivity, FeedLink, FoldedLinks } from '../shared/api.ts'
import { FEED_LINKS_PER_DAY, FEED_PAGE_SIZE } from './config.ts'
import { COMMENTS_SHOWN, commentFrom } from './comments.ts'
import { type Db, now } from './db.ts'
import { FOLLOW } from './circle.ts'
import { FROM_DOMAIN } from './domain.ts'
import { NOT_HIDDEN } from './hidden.ts'
import { POST, sharesSince } from './shares.ts'

export interface LinkFilter {
  /** Only links from accounts this one follows. */
  followedBy?: string
  /** Only links from this account. */
  by?: string
  /** Only links from this host, as it appears in a normalized URL. */
  domain?: string
  /** Whose follows decide which comments show. Nobody signed in sees none. */
  viewer?: string
  /** Count shares too. We only hold them for accounts that signed-in people follow. */
  shares: boolean
}

/** What the accounts in a filter did, apart from what is hidden, with the links in it. */
function activitySql({ followedBy, by, domain, shares }: LinkFilter): string {
  const where = [
    NOT_HIDDEN,
    followedBy !== undefined && 'did IN (SELECT subject_did FROM follow WHERE follower_did = @followedBy)',
    by !== undefined && 'did = @by',
    domain !== undefined && FROM_DOMAIN,
  ].filter(Boolean)
  const and = (...conditions: string[]) => [...where, ...conditions].join(' AND ')
  return `
WITH activity AS (
  SELECT 'save' AS kind, link_id, did, handle, original_url, record_uri, saved_at AS at, saver_note AS words FROM visible_save
  WHERE ${and('saved_at <= @asOf')}
  ${shares ? `UNION ALL
  SELECT 'share', link_id, did, handle, original_url, record_uri, shared_at, text FROM visible_share
  WHERE ${and('shared_at > @since', 'shared_at <= @asOf')}` : ''}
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
  words: string | null
  saved_by_you: 0 | 1
  relation: FeedActivity['relation']
}

/** A feed link before pictures are added. */
type ListedLink = Omit<FeedLink, 'activity'> & { id: number; activity: Omit<FeedActivity, 'avatarUrl'>[] }

export interface FeedPage {
  links: ListedLink[]
  cursor: string | null
}

/**
 * Links from followed accounts, the most recently saved or shared first. Each account gets a few
 * links a day, and the rest are folded behind the last of them. A link from several accounts is
 * always shown, and doesn't use up anyone's few.
 */
export function friendsFeed(db: Db, viewer: string, cursor?: string): FeedPage {
  return readPage(db, { followedBy: viewer, viewer, shares: true }, `accounts > 1 OR place <= ${FEED_LINKS_PER_DAY}`, cursor)
}

/** The links folded behind one, given the `did` and `after` that came with it. */
export function foldedLinks(db: Db, viewer: string, { did, after }: Pick<FoldedLinks, 'did' | 'after'>, cursor = after): FeedPage {
  const folded = `accounts = 1 AND place > ${FEED_LINKS_PER_DAY} AND did = @did AND day = substr(@after, 1, 10)`
  const { links, cursor: next } = readPage(db, { followedBy: viewer, viewer, shares: true }, folded, cursor, { did, after })
  return { links: links.map((link) => ({ ...link, more: null })), cursor: next }
}

export function countLinks(db: Db, filter: LinkFilter): number {
  return db
    .prepare<object, number>(`${activitySql(filter)} SELECT count(DISTINCT link_id) FROM activity`)
    .pluck()
    .get(parameters(filter, now()))!
}

const parameters = ({ shares, viewer, ...named }: LinkFilter, asOf: string) => ({ ...named, viewer: viewer ?? null, asOf, ...(shares && { since: sharesSince() }) })

/** Links with activity that passes the filter, the most recent first. */
export function listLinks(db: Db, filter: LinkFilter, cursor?: string): FeedPage {
  const { links, cursor: next } = readPage(db, filter, 'true', cursor)
  return { links: links.map((link) => ({ ...link, more: null })), cursor: next }
}

/**
 * A page of links that pass a condition on `accounts`, how many accounts a link is from, and
 * `place`, its position among the links only its account had that `day`, in UTC.
 */
function readPage(db: Db, filter: LinkFilter, condition: string, cursor?: string, extra: object = {}): FeedPage {
  const withActivity = activitySql(filter)
  // A cursor is the time and link of the last entry shown, then when the first page was read.
  // Later pages ignore anything newer than that, which could move links in or out of a fold.
  const [time, id, asOf = now()] = cursor?.split('|') ?? []
  const named = parameters(filter, asOf)
  const page = db
    .prepare<object, { link_id: number; newest: string; accounts: number; place: number; total: number }>(
      `${withActivity},
       grouped AS (
         SELECT link_id, max(at) AS newest, substr(max(at), 1, 10) AS day, min(did) AS did, count(DISTINCT did) AS accounts
         FROM activity GROUP BY link_id
       ),
       placed AS (
         SELECT *, row_number() OVER (theirs ORDER BY newest DESC, link_id DESC) AS place, count(*) OVER theirs AS total
         FROM grouped WINDOW theirs AS (PARTITION BY accounts > 1, did, day)
       )
       SELECT link_id, newest, accounts, place, total FROM placed
       WHERE (${condition}) AND (newest, link_id) < (@time, @id) ORDER BY newest DESC, link_id DESC LIMIT @limit`,
    )
    .all({ ...named, ...extra, time: time ?? '~', id: Number(id) || 0, limit: FEED_PAGE_SIZE + 1 }) // ~ sorts after every time
  const shown = page.slice(0, FEED_PAGE_SIZE)
  const rows = db
    .prepare<object, Row>(
      `${withActivity}
       SELECT kind, link_id, did, handle, original_url, record_uri, at, link.page_title,
         CASE WHEN ${COMMENTS_SHOWN} THEN words END AS words,
         link_id IN (SELECT link_id FROM visible_save WHERE did = @viewer) AS saved_by_you,
         CASE WHEN did = @viewer THEN 'you' WHEN did IN (SELECT subject_did FROM follow WHERE follower_did = @viewer) THEN 'followed' ELSE 'other' END AS relation
       FROM activity JOIN link ON link.id = link_id
       WHERE link_id IN (SELECT value FROM json_each(@ids)) ORDER BY at DESC`,
    )
    .all({ ...named, ids: JSON.stringify(shown.map((row) => row.link_id)) })
  const byLink = Map.groupBy(rows, (row) => row.link_id)
  const cursorAt = (row: { newest: string; link_id: number }) => `${row.newest}|${row.link_id}|${asOf}`
  return {
    links: shown.map((row) => {
      const activity = byLink.get(row.link_id)!
      const { did, handle, original_url, page_title, saved_by_you } = activity[0]!
      const isLastBeforeFold = row.accounts === 1 && row.place === FEED_LINKS_PER_DAY && row.total > FEED_LINKS_PER_DAY
      return {
        id: row.link_id,
        url: original_url,
        pageTitle: page_title,
        savedByYou: saved_by_you === 1,
        activity: latestPerAccount(activity),
        more: isLastBeforeFold ? { did, handle, count: row.total - FEED_LINKS_PER_DAY, after: cursorAt(row) } : null,
      }
    }),
    cursor: page.length > shown.length ? cursorAt(shown.at(-1)!) : null,
  }
}

/** One save and one share at most from each account, its newest. */
function latestPerAccount(rows: Row[]): ListedLink['activity'] {
  const latest = new Map<string, Row>()
  for (const row of rows) {
    const key = `${row.kind} ${row.did}`
    if (!latest.has(key)) latest.set(key, row)
  }
  return [...latest.values()].map(({ kind, did, handle, at, record_uri, words, page_title, relation }) => ({
    kind,
    did,
    handle,
    at,
    postUrl: kind === 'share' ? `https://bsky.app/profile/${did}/post/${record_uri.slice(record_uri.lastIndexOf('/') + 1)}` : null,
    comment: commentFrom(words, page_title),
    relation,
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
