import { SHARE_DAYS } from './config.ts'
import { type Db, now } from './db.ts'
import { normalizeUrl } from './normalize-url.ts'
import { ensureLink, isObject, recordTime } from './records.ts'

export const POST = 'app.bsky.feed.post'

/** Links to Bluesky itself, and to the GIFs its app embeds as if they were links. */
const IGNORED_HOSTS = ['bsky.app', 'tenor.com', 'giphy.com', 'klipy.com']

interface Post {
  createdAt: string
  /** Original URLs by normalized URL, so the same link in the card and the text counts once. */
  links: Map<string, string>
}

export function postUri(did: string, rkey: string): string {
  return `at://${did}/${POST}/${rkey}`
}

/** The links a top-level post shares, or null if it shares none. */
export function parsePost(rkey: string, record: unknown): Post | null {
  if (!isObject(record) || record.reply) return null
  const links = new Map<string, string>()
  for (const url of [cardUrl(record.embed), ...textUrls(record.facets)]) {
    const normalized = typeof url === 'string' ? normalizeUrl(url) : null
    if (typeof url !== 'string' || !normalized || isIgnored(normalized)) continue
    if (!links.has(normalized)) links.set(normalized, url)
  }
  const createdAt = links.size > 0 ? recordTime(rkey, record.createdAt) : null
  return createdAt ? { createdAt, links } : null
}

/** The link card, which can sit beside a quoted post. The quoted post's own links are not shares. */
function cardUrl(embed: unknown): unknown {
  if (!isObject(embed)) return null
  if (isObject(embed.external)) return embed.external.uri
  return isObject(embed.media) && isObject(embed.media.external) ? embed.media.external.uri : null
}

function textUrls(facets: unknown): unknown[] {
  if (!Array.isArray(facets)) return []
  return facets
    .flatMap((facet: unknown) => (isObject(facet) && Array.isArray(facet.features) ? (facet.features as unknown[]) : []))
    .map((feature) => (isObject(feature) && feature.$type === 'app.bsky.richtext.facet#link' ? feature.uri : null))
}

function isIgnored(url: string): boolean {
  const { hostname } = new URL(url)
  return IGNORED_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`))
}

/** Replaces a post's shares with those it has now. Safe to repeat. */
export function putPost(db: Db, did: string, rkey: string, record: unknown): void {
  const post = parsePost(rkey, record)
  db.transaction(() => {
    deletePost(db, did, rkey)
    if (!post || post.createdAt < sharesSince()) return
    const insert = db.prepare(
      'INSERT INTO share (record_uri, link_id, did, original_url, created_at, indexed_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    for (const [normalized, url] of post.links) {
      insert.run(postUri(did, rkey), ensureLink(db, normalized), did, url, post.createdAt, now())
    }
  })()
}

export function deletePost(db: Db, did: string, rkey: string): void {
  db.prepare('DELETE FROM share WHERE record_uri = ?').run(postUri(did, rkey))
}

/** Shares from before this are dropped. */
export function sharesSince(nowMs = Date.now()): string {
  return new Date(nowMs - SHARE_DAYS * 86_400_000).toISOString()
}

export function pruneShares(db: Db): void {
  db.prepare('DELETE FROM share WHERE min(created_at, indexed_at) < ?').run(sharesSince())
}
