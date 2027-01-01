/** What the JSON API returns. The web app and server share these types. */

export interface PopularSaver {
  did: string
  /** Null when the account's handle could not be verified. Show the DID instead. */
  handle: string | null
  /** The account's most recent save of the link. ISO 8601, UTC. */
  savedAt: string
  /** The account's Bluesky profile picture, if it has one and it arrived in time. */
  avatarUrl: string | null
  /** How the viewer knows this account. Everyone is "other" when signed out. */
  relation: 'you' | 'followed' | 'other'
  /** What the saver said about the link. Only from the viewer and accounts they follow. */
  comment: string | null
}

export interface PopularLink {
  /** The original URL from the most recent save. */
  url: string
  pageTitle: string | null
  pageDescription: string | null
  /** True when the viewer has ever saved the link, even if too long ago to be in `savers`. */
  savedByYou: boolean
  /** At least two distinct accounts, most recent first. */
  savers: PopularSaver[]
}

/** The id of the script element in Popular's page that holds its list. */
export const POPULAR_IN_PAGE = 'popular'

export interface PopularResponse {
  windowDays: number
  links: PopularLink[]
  /** Some page titles are still being fetched. Ask again in a moment to get them. */
  titlesPending: boolean
}

export interface Me {
  /** Null when nobody is signed in. */
  account: {
    did: string
    /** Null when the handle could not be verified. */
    handle: string | null
    /** False when the account is not on the server's allowlist, so it can only look. */
    canWrite: boolean
    avatarUrl: string | null
  } | null
}

/** An account someone may be typing the handle of. */
export interface AccountSuggestion {
  did: string
  handle: string
  /** The name it gives itself on Bluesky, if any. Anyone can pick any name. */
  displayName: string | null
  avatarUrl: string | null
}

export interface SuggestionsResponse {
  /** Best first. Empty when nothing fits or Bluesky didn't answer. */
  accounts: AccountSuggestion[]
}

export interface SignInRequest {
  /** A handle or DID. */
  account: string
  /** The page of Strandline to come back to, as a path. The front page when left out. */
  returnTo?: string
}

export interface SignInResponse {
  /** Where to send the browser. It comes back to Strandline afterwards. */
  url: string
}

/**
 * Starts a sign-in from the iOS app. The app opens the `url` it gets back in a browser, which ends at
 * the app's return address with either a `code`, or `sign-in` set to `cancelled`, `failed` or
 * `waiting`, the last with the day to come back in `until` if there is one.
 */
export interface AppSignInRequest {
  /** A handle or DID. */
  account: string
  /** The SHA-256 of a secret made for this sign-in, as base64url without padding. */
  challenge: string
}

/** Collects that sign-in. The code works once, for a minute. */
export interface AppSessionRequest {
  code: string
  secret: string
}

export interface AppSessionResponse {
  /** Send it as `Authorization: Bearer` with every request. */
  token: string
}

/** One of the signed-in account's own saves. */
export interface OwnSave {
  rkey: string
  /** Only community saves can be edited or deleted here. */
  source: 'community' | 'semble'
  url: string
  tags: string[]
  /** ISO 8601, UTC. */
  savedAt: string
  saverTitle: string | null
  /** Often the page's own description, copied by the app that made the save. */
  saverDescription: string | null
  /** What the saver said about the link. */
  saverNote: string | null
  pageTitle: string | null
}

export interface SavesResponse {
  /** Newest first. */
  saves: OwnSave[]
  /** Pass as `cursor` to get the next page. Null on the last one. */
  cursor: string | null
  titlesPending: boolean
}

export interface FeedActivity {
  kind: 'save' | 'share'
  did: string
  /** Null when the handle could not be verified. */
  handle: string | null
  /** ISO 8601, UTC. */
  at: string
  /** The Bluesky post, for a share. */
  postUrl: string | null
  /** The save's note or the post's text. Only from the viewer and accounts they follow. */
  comment: string | null
  avatarUrl: string | null
  relation: PopularSaver['relation']
}

export interface FeedLink {
  /** The original URL from the newest activity. */
  url: string
  pageTitle: string | null
  /** True when the viewer has ever saved the link. */
  savedByYou: boolean
  /** Newest first. At most one save and one share per account. */
  activity: FeedActivity[]
  /** Set on the last link shown from an account that has more that day. Only the friends feed folds. */
  more: FoldedLinks | null
}

/** Links only this account saved or posted, left out of the friends feed so it can't fill it. */
export interface FoldedLinks {
  did: string
  handle: string | null
  count: number
  /** Pass to `/api/feed/more`, with `did` as `account`, to list them. */
  after: string
}

export interface FeedResponse {
  /** The most recently saved or shared first. */
  links: FeedLink[]
  /** Pass as `cursor` to get the next page. Null on the last one. */
  cursor: string | null
  titlesPending: boolean
  /** Set while followed accounts are still being read. `total` is 0 until the follows are known. */
  reading: { done: number; total: number } | null
}

/** Whose links a domain's page lists. "you" is the viewer's own saves, from `/api/saves`. */
export type DomainList = 'everyone' | 'friends' | 'you'

export interface DomainResponse {
  domain: string
  /** How many entries each list has. Signed-out viewers only have "everyone", which counts saves only. */
  lists: { list: DomainList; count: number }[]
  /** The list to open: the one asked for, unless it is empty and another is not. */
  open: DomainList
  reading: FeedResponse['reading']
}

export interface AccountResponse extends FeedResponse {
  account: Pick<PopularSaver, 'did' | 'handle' | 'avatarUrl' | 'relation'>
  /** True when the viewer follows the account. Otherwise the list has only its saves. */
  includesShares: boolean
}

export interface NewSaveRequest {
  url: string
  tags?: string[]
  title?: string
  /** What the viewer's browser calls the page. Becomes the title if none is given and the server can't read the page's own. */
  browserTitle?: string
  description?: string
  note?: string
}

/** The tags on the viewer's saves, the likeliest to be wanted first. */
export interface TagsResponse {
  /** `count` is how many of the viewer's saves have the tag. */
  tags: { name: string; count: number }[]
}

/** Fields left out stay as they are. Null or an empty string removes one. `tags` replaces them all. */
export interface EditSaveRequest {
  title?: string | null
  description?: string | null
  note?: string | null
  tags?: string[]
}

export interface HealthResponse {
  /** `stream_stopped` comes with a 503. A rebuild is normal, and ends by itself. */
  status: 'ok' | 'rebuilding' | 'stream_stopped'
  cursorAgeSeconds: number | null
}

export interface ErrorResponse {
  error:
    | 'index_not_ready'
    | 'not_found'
    | 'invalid_request'
    | 'unknown_handle'
    | 'signed_out'
    | 'sign_in_expired'
    | 'writes_not_allowed'
    | 'wrong_origin'
    | 'upstream_failed'
    | 'too_many_requests'
    | 'internal'
  message: string
}
