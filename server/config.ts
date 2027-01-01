import { readSettings } from './settings.ts'

export const INDEX_DB = process.env.INDEX_DB ?? 'index.db'
export const AUTH_DB = process.env.AUTH_DB ?? 'auth.db'

export const JETSTREAM_URL = process.env.JETSTREAM_URL ?? 'https://jetstream.us-east.bsky.network'
export const RELAY_URL = process.env.RELAY_URL ?? 'https://relay1.us-west.bsky.network'
export const PLC_URL = 'https://plc.directory'
/** Bluesky's public API, asked for profile pictures, and for accounts to suggest at sign-in. */
export const APPVIEW_URL = 'https://public.api.bsky.app'
/** Where Bluesky serves profile pictures. The browser loads them from here. */
export const AVATAR_HOST = 'https://cdn.bsky.app'
export const AVATAR_KEEP_HOURS = 6
/** How long an answer waits for profile pictures. */
export const AVATAR_WAIT_MS = 1_000
/** The same for Popular's page, which shows nothing until it arrives. */
export const PAGE_AVATAR_WAIT_MS = 200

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
/**
 * The longest one repo may take to read, on top of a wait its host asked for, and the most of one
 * collection to take. Anyone can run a host, and a slow or endless one would hold up the rest. On
 * 2026-12-29 the largest repos took 24 seconds and 9 MB.
 */
export const REPO_READ_MS = 120_000
export const COLLECTION_MAX_BYTES = 30_000_000
/** When to stop starting on repos, so that many slow ones can't hold things up either. */
export const REBUILD_ROUND_MS = 15 * 60_000
/** Shorter, because the stream is stopped meanwhile. */
export const RETRY_ROUND_MS = 5 * 60_000
/** How long to leave a repo that couldn't be read. Doubles after each failure in a row, up to the maximum. */
export const FAILURE_RETRY_HOURS = 1
export const FAILURE_RETRY_MAX_HOURS = 7 * 24
/** How often to look for failures that are due. */
export const FAILURE_CHECK_MS = 60_000
/** How long to leave the relay alone after it doesn't answer. */
export const RELAY_REST_MS = 60_000

const settings = readSettings(process.env)
/** The network address to listen on. By default only this machine can reach the server. */
export const LISTEN_HOST = settings.listenHost
export const PORT = settings.port
/** Where to publish usage and health, or null not to. It must not be reachable by the public. */
export const METRICS_PORT = settings.metricsPort
/** Where people open the app. */
export const ORIGIN = settings.origin
/** Whether this is a public server rather than a copy on someone's own machine. */
export const IS_HOSTED = settings.isHosted
export const OAUTH_PRIVATE_KEY = settings.oauthPrivateKey
/** The iOS app that may take over sign-ins at this address, or null for none. */
export const IOS_APP_ID = settings.iosAppId
export const APP_RETURN_PATH = '/app/signed-in'
/**
 * Where a sign-in in the iOS app ends. Only an app this site names can catch its HTTPS address. Any
 * app can claim the other, which is for trying the app against a server on your own machine.
 */
export const APP_RETURN_URL = IS_HOSTED ? ORIGIN + APP_RETURN_PATH : 'strandline://signed-in'
/** The header in which a proxy gives the visitor's address. Anyone can send it if there is no proxy. */
export const CLIENT_IP_HEADER = settings.clientIpHeader
/** Accounts Strandline may write to. Records are public, so this starts empty. */
export const WRITE_LIST = settings.writeList
export const CAN_WRITE_TO = settings.canWriteTo
/** How Strandline names itself to other servers. */
export const USER_AGENT = IS_HOSTED ? `strandline (+${ORIGIN})` : 'strandline'

/**
 * How long a sign-in lasts. 14 days is the atproto spec's limit for apps that can't prove who they
 * are. A hosted one can, and has no limit, but we read the follows of everyone signed in, so
 * people who left shouldn't count for ever.
 */
export const SESSION_DAYS = IS_HOSTED ? 90 : 14

/** How long the iOS app has to collect a sign-in. It does so at once. */
export const APP_CODE_MS = 60_000

/** The saves stream has stopped if its cursor is older. Reading repos again can hold it up for a while. */
export const HEALTHY_CURSOR_MS = 15 * 60_000

/** How many accounts get in without waiting, and how many a day after that. See members.ts. */
export const MEMBERS_AT_ONCE = 50
export const MEMBERS_PER_DAY = 10
export const MEMBERS_MAX = settings.membersMax
/** An ntfy topic to send news to. Anyone who knows the address can read it. */
export const NOTIFY_URL = settings.notifyUrl

/** How often to end sign-ins that have run out, and let in people who are waiting. */
export const SESSION_CHECK_MS = 3_600_000

/** How often to look for changes to what is hidden, which a command makes beside the server. */
export const HIDDEN_CHECK_MS = 30_000

/** Requests to the API from one visitor. A page waiting for titles asks 40 times a minute. */
export const API_LIMIT = { max: 600, windowMs: 60_000 }
/** The same for a visitor who isn't signed in, which is what crawlers are. */
export const SIGNED_OUT_LIMIT = { max: 120, windowMs: 60_000 }
/**
 * The same for all the bots that give their name, together, since one can have many addresses. On
 * 2026-12-30 one made about 120 a minute, and used CPU slightly faster than the machine earns it.
 */
export const BOT_LIMIT = { max: 30, windowMs: 60_000 }
/**
 * How many titles all signed-out visitors together can have fetched from other sites, outside
 * Popular. On 2026-12-30 a crawler reading every domain page set off 10,000 in an hour.
 */
export const SIGNED_OUT_TITLES = { max: 100, windowMs: 600_000 }
/** Each sign-in started makes several requests to other servers. */
export const SIGN_IN_LIMIT = { max: 20, windowMs: 600_000 }

/** How many accounts to suggest while a handle is typed. More would run off the bottom of a phone. */
export const SUGGESTIONS_MAX = 4

export const SAVES_PAGE_SIZE = 50
export const FEED_PAGE_SIZE = 50
/** How many links one account gets in the friends feed for a day before the rest are folded away. */
export const FEED_LINKS_PER_DAY = 3

export const SHARE_DAYS = 30
/** How many of an account's follows to read, the newest first. Each one means reading another repo. */
export const FOLLOWS_MAX = 5_000
/**
 * Jetstream takes account filters in the URL, and refuses one over about 8 KB. Past this
 * length, about 165 accounts, read everyone's posts and drop the rest here.
 */
export const JETSTREAM_FILTER_CHARS = 7_000

export const POPULAR_WINDOW_DAYS = 7
export const POPULAR_HALF_LIFE_HOURS = 48
export const POPULAR_MIN_ACCOUNTS = 2
export const POPULAR_LIMIT = 50
/** How long signed-out visitors get the same Popular before it is worked out again. */
export const POPULAR_KEEP_MS = 3 * 60_000

export const PAGE_MAX_BYTES = 1_000_000
export const PAGE_CONCURRENCY = 24
/** A domain's page can want 50 pages from one site, which shouldn't get them all at once. */
export const PAGE_CONCURRENCY_PER_HOST = 8
/** How long a list waits for missing titles. Most arrive in time, so few change on screen. */
export const TITLE_WAIT_MS = 1_000
/** How long a save that came with its browser's title waits to see whether that is needed. */
export const SAVE_TITLE_WAIT_MS = 2_000
/** How long to leave a page alone after failing to read it. */
export const PAGE_RETRY_HOURS = 24
