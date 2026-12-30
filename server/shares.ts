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
  /** What the post says. Null if that is only links. */
  text: string | null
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
  return createdAt ? { createdAt, links, text: wordsOf(record) } : null
}

/**
 * A post's text without links that are written out and stand apart from its sentences, which the
 * feed already shows. "Obsessed with example.com, a..." makes no sense without its link, so that
 * one stays. So does a link behind words, such as "this essay".
 */
function wordsOf({ text, facets }: Record<string, unknown>): string | null {
  if (typeof text !== 'string') return null
  let words = text
  let next = Infinity
  const links = spelledOutLinks(text, facets)
  const followsLink = (start: number) => links.some(({ end }) => end < start && text.slice(end, start).trim() === '')
  // From the end, so that dropping one link leaves the positions of those before it alone.
  for (const { start, end } of links.toReversed()) {
    if (end > next) continue // overlaps the link after it
    next = start
    const before = words.slice(0, start).trimEnd()
    const startsLine = before === '' || words.slice(before.length, start).includes('\n')
    const endsLine = /^[ \t]*(\n|$)/.test(words.slice(end))
    if (endsLine && (startsLine || followsLink(start) || !/[\p{L}\p{N},]$/u.test(before))) words = words.slice(0, start) + words.slice(end)
  }
  return words.replace(/[ \t]+(?=\n|$)/g, '').replace(/\n{3,}/g, '\n\n').trim() || null
}

/** Where a post writes out a link, in order. Facets count in UTF-8 bytes, and these in characters. */
function spelledOutLinks(text: string, facets: unknown): { start: number; end: number }[] {
  const bytes = Buffer.from(text)
  const lengthOf = (byteEnd: number) => bytes.subarray(0, byteEnd).toString().length
  return (Array.isArray(facets) ? (facets as unknown[]) : [])
    .flatMap((facet) => {
      const [url] = textUrls([facet])
      const { byteStart, byteEnd } = isObject(facet) && isObject(facet.index) ? facet.index : {}
      if (typeof url !== 'string' || typeof byteStart !== 'number' || typeof byteEnd !== 'number' || byteStart < 0 || byteEnd <= byteStart) return []
      // Apps shorten the end of a long link, as in "example.com/a-long-ti..."
      const shown = withoutScheme(bytes.subarray(byteStart, byteEnd).toString()).replace(/(\.{3}|…)$/, '')
      return shown && withoutScheme(url).startsWith(shown) ? [{ start: lengthOf(byteStart), end: lengthOf(byteEnd) }] : []
    })
    .toSorted((a, b) => a.start - b.start)
}

const withoutScheme = (url: string) => url.replace(/^(https?:\/\/)?(www\.)?/i, '').toLowerCase()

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
      'INSERT INTO share (record_uri, link_id, did, original_url, created_at, indexed_at, text) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    for (const [normalized, url] of post.links) {
      insert.run(postUri(did, rkey), ensureLink(db, normalized), did, url, post.createdAt, now(), post.text)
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
