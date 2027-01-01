import { setTimeout as sleep } from 'node:timers/promises'
import { Parser } from 'htmlparser2'
import { PAGE_CONCURRENCY, PAGE_CONCURRENCY_PER_HOST, PAGE_MAX_BYTES, PAGE_RETRY_HOURS } from './config.ts'
import { type Db, now } from './db.ts'
import { type GuardedFetch, guardedFetch } from './guarded-fetch.ts'
import { normalizeUrl } from './normalize-url.ts'
import { ensureLink } from './records.ts'

export interface PageInfo {
  title: string | null
  description: string | null
}

/** Reads what a web page says about itself. Throws if it can't be read or isn't HTML. */
export async function fetchPage(url: string, fetch: GuardedFetch = guardedFetch): Promise<PageInfo> {
  const { status, headers, bytes } = await fetch(url, {
    maxBytes: PAGE_MAX_BYTES,
    truncate: true, // the title is near the top, and plenty of pages are larger than this
    contentTypes: ['text/html', 'application/xhtml+xml'],
  })
  // Error and bot-check pages have titles too, but not the link's.
  if (status !== 200) throw new Error(`${status} from ${new URL(url).host}`)
  return parsePage(decode(bytes, headers.get('content-type')))
}

export function parsePage(html: string): PageInfo {
  const found: Record<string, string> = {}
  let title: string | null = null
  let inTitle = false
  let svgDepth = 0
  const parser = new Parser({
    onopentag(name, { property, name: metaName, content }) {
      if (name === 'svg') svgDepth++
      // An SVG icon can have a title of its own.
      if (name === 'title' && title === null && svgDepth === 0) {
        inTitle = true
        title = ''
      }
      const key = (property ?? metaName)?.toLowerCase()
      if (name === 'meta' && key && content) found[key] ??= content
    },
    ontext(text) {
      if (inTitle) title += text
    },
    onclosetag(name) {
      if (name === 'svg') svgDepth--
      if (name === 'title') inTitle = false
    },
  })
  parser.end(html)
  // og:title usually leaves out the site's name, which is shown separately.
  return {
    title: tidy(found['og:title'], 300) ?? tidy(title, 300),
    description: tidy(found['og:description'], 500) ?? tidy(found.description, 500),
  }
}

export function tidy(text: string | null | undefined, maxLength: number): string | null {
  const tidied = text?.replace(/[\s\p{Cc}]+/gu, ' ').trim()
  if (!tidied) return null
  const characters = Array.from(tidied) // whole characters, so an emoji is never cut in half
  return characters.length > maxLength ? `${characters.slice(0, maxLength - 1).join('')}…` : tidied
}

function decode(bytes: Buffer, contentType: string | null): string {
  const label =
    /charset\s*=\s*["']?([\w-]+)/i.exec(contentType ?? '')?.[1] ??
    /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(bytes.subarray(0, 1024).toString('latin1'))?.[1] ??
    'utf-8'
  try {
    return new TextDecoder(label).decode(bytes)
  } catch {
    return bytes.toString('utf8') // an encoding nobody has heard of
  }
}

/** Fetches page titles in the background, for links that are about to be shown. */
export class PageFetcher {
  #fetch: GuardedFetch
  #queue: { db: Db; id: number; url: string }[] = []
  #wanted = new Set<number>()
  /** The host of each page being fetched now. */
  #running: string[] = []

  constructor(fetch: GuardedFetch = guardedFetch) {
    this.#fetch = fetch
  }

  /** Starts fetching whichever of these links need it and `mayFetch` allows. True if any are still on their way. */
  request(db: Db, links: { id: number; url: string }[], mayFetch = () => true): boolean {
    const retryBefore = new Date(Date.now() - PAGE_RETRY_HOURS * 3_600_000).toISOString()
    const needsFetch = db
      .prepare<[number, string], number>(
        `SELECT 1 FROM link WHERE id = ? AND (fetch_status IS NULL OR (fetch_status = 'failed' AND fetched_at < ?))`,
      )
      .pluck()
    let pending = false
    for (const { id, url } of links) {
      if (!needsFetch.get(id, retryBefore)) continue
      if (!this.#wanted.has(id) && !mayFetch()) continue
      pending = true
      if (this.#wanted.has(id)) continue
      this.#wanted.add(id)
      this.#queue.push({ db, id, url })
    }
    this.#start()
    return pending
  }

  /** Waits until none of these links are being fetched, or the time is up. */
  async settled(links: { id: number }[], maxMs: number): Promise<void> {
    const until = Date.now() + maxMs
    while (Date.now() < until && links.some(({ id }) => this.#wanted.has(id))) await sleep(25)
  }

  /** The page's own title, or null if it has none, can't be read or takes too long. */
  async titleOf(db: Db, url: string, maxMs: number): Promise<string | null> {
    const normalized = normalizeUrl(url)
    if (!normalized) return null
    const link = { id: ensureLink(db, normalized), url }
    this.request(db, [link])
    await this.settled([link], maxMs)
    if (!db.open) return null // a rebuild replaced this index meanwhile
    return db.prepare<[number], string | null>('SELECT page_title FROM link WHERE id = ?').pluck().get(link.id) ?? null
  }

  /** Drops everything asked for so far. Link ids mean nothing once the index is replaced. */
  reset(): void {
    this.#queue = []
    this.#wanted.clear()
  }

  /** Starts as many queued fetches as the limits allow. */
  #start(): void {
    while (this.#running.length < PAGE_CONCURRENCY) {
      const next = this.#queue.findIndex(({ url }) => this.#running.filter((host) => host === hostOf(url)).length < PAGE_CONCURRENCY_PER_HOST)
      if (next === -1) return
      const [page] = this.#queue.splice(next, 1)
      const host = hostOf(page!.url)
      this.#running.push(host)
      void this.#fetchTitle(page!).finally(() => {
        this.#running.splice(this.#running.indexOf(host), 1)
        this.#start()
      })
    }
  }

  async #fetchTitle({ db, id, url }: { db: Db; id: number; url: string }): Promise<void> {
    const page = await fetchPage(url, this.#fetch).catch(() => null)
    if (!db.open) return // a rebuild replaced this index meanwhile
    db.prepare(
      'UPDATE link SET page_title = ?, page_description = ?, fetch_status = ?, fetched_at = ? WHERE id = ?',
    ).run(page?.title ?? null, page?.description ?? null, page ? 'ok' : 'failed', now(), id)
    this.#wanted.delete(id)
  }
}

const hostOf = (url: string) => new URL(url).host
