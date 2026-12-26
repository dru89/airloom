export const INDEX_DB = process.env.INDEX_DB ?? 'index.db'

export const JETSTREAM_URL = process.env.JETSTREAM_URL ?? 'https://jetstream.us-east.bsky.network'
export const RELAY_URL = process.env.RELAY_URL ?? 'https://relay1.us-west.bsky.network'
export const PLC_URL = 'https://plc.directory'

/** Hosted Jetstream instances reject sequence numbers older than this. */
export const CURSOR_MAX_AGE_HOURS = 36

export const BACKFILL_CONCURRENCY = 16
/** One try, then one more after each delay. */
export const RETRY_DELAYS_MS = [1_000, 4_000]
/**
 * The longest to wait when a rate-limited host says how long. A rebuild can sit out the PDS
 * software's 5-minute window. Otherwise waiting would hold up the stream, so the failure is
 * stored and retried on the next start.
 */
export const REBUILD_MAX_WAIT_MS = 300_000
export const DEFAULT_MAX_WAIT_MS = 10_000

/** Only this machine can reach the server. */
export const HOST = '127.0.0.1'
export const PORT = Number(process.env.PORT ?? 3000)

export const POPULAR_WINDOW_DAYS = 7
export const POPULAR_HALF_LIFE_HOURS = 48
export const POPULAR_MIN_ACCOUNTS = 2
export const POPULAR_LIMIT = 50

export const PAGE_MAX_BYTES = 1_000_000
export const PAGE_CONCURRENCY = 8
/** How long to leave a page alone after failing to read it. */
export const PAGE_RETRY_HOURS = 24
