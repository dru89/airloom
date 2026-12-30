export const INDEX_DB = process.env.INDEX_DB ?? 'index.db'
export const AUTH_DB = process.env.AUTH_DB ?? 'auth.db'

export const JETSTREAM_URL = process.env.JETSTREAM_URL ?? 'https://jetstream.us-east.bsky.network'
export const RELAY_URL = process.env.RELAY_URL ?? 'https://relay1.us-west.bsky.network'
export const PLC_URL = 'https://plc.directory'
/** Bluesky's public API, asked only for profile pictures. */
export const APPVIEW_URL = 'https://public.api.bsky.app'
/** Where Bluesky serves profile pictures. The browser loads them from here. */
export const AVATAR_HOST = 'https://cdn.bsky.app'
export const AVATAR_KEEP_HOURS = 6
/** How long an answer waits for profile pictures. */
export const AVATAR_WAIT_MS = 1_000

/** Hosted Jetstream instances reject sequence numbers older than this. */
export const CURSOR_MAX_AGE_HOURS = 36

export const BACKFILL_CONCURRENCY = 16
/** One try, then one more after each delay. */
export const RETRY_DELAYS_MS = [1_000, 4_000]
/**
 * The longest to wait when a rate-limited host says how long. A rebuild can sit out the PDS
 * software's 5-minute window. Otherwise waiting would hold up the stream, so the failure is
 * stored and retried later.
 */
export const REBUILD_MAX_WAIT_MS = 300_000
export const DEFAULT_MAX_WAIT_MS = 10_000
/** How long to leave a repo that couldn't be read. Doubles after each failure in a row, up to the maximum. */
export const FAILURE_RETRY_HOURS = 1
export const FAILURE_RETRY_MAX_HOURS = 7 * 24
/** How often to look for failures that are due. */
export const FAILURE_CHECK_MS = 60_000
/** How long to leave the relay alone after it doesn't answer. */
export const RELAY_REST_MS = 60_000

/** Only this machine can reach the server. */
export const HOST = '127.0.0.1'
export const PORT = Number(process.env.PORT ?? 3000)

/** Where the app is opened. Not localhost: a cookie set on one is not sent to the other. */
export const ORIGIN = `http://${HOST}:${PORT}`

/** Accounts Strandline may write to. Records are public, so this starts empty. */
export const WRITE_ALLOWLIST = parseAllowlist(process.env.WRITE_ALLOWLIST ?? '')

/** The atproto spec's limit for sessions of apps that, like this one, can't prove who they are. */
export const SESSION_DAYS = 14

export const SAVES_PAGE_SIZE = 50
export const FEED_PAGE_SIZE = 50
/** How many links one account gets in the friends feed for a day before the rest are folded away. */
export const FEED_LINKS_PER_DAY = 3

export const SHARE_DAYS = 30
/**
 * Jetstream takes account filters in the URL, and refuses one over about 8 KB. Past this
 * length, about 165 accounts, read everyone's posts and drop the rest here.
 */
export const JETSTREAM_FILTER_CHARS = 7_000

export const POPULAR_WINDOW_DAYS = 7
export const POPULAR_HALF_LIFE_HOURS = 48
export const POPULAR_MIN_ACCOUNTS = 2
export const POPULAR_LIMIT = 50

export const PAGE_MAX_BYTES = 1_000_000
export const PAGE_CONCURRENCY = 24
/** A domain's page can want 50 pages from one site, which shouldn't get them all at once. */
export const PAGE_CONCURRENCY_PER_HOST = 8
/** How long a list waits for missing titles. Most arrive in time, so few change on screen. */
export const TITLE_WAIT_MS = 1_000
/** How long to leave a page alone after failing to read it. */
export const PAGE_RETRY_HOURS = 24

export function parseAllowlist(value: string): ReadonlySet<string> {
  const dids = value.split(',').map((did) => did.trim()).filter(Boolean)
  const bad = dids.find((did) => !/^did:(plc|web):\S+$/.test(did))
  if (bad) throw new Error(`WRITE_ALLOWLIST takes DIDs separated by commas, not "${bad}"`)
  return new Set(dids)
}
