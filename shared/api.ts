/** What the JSON API returns. The web app and server share these types. */

export interface PopularSaver {
  did: string
  /** Null when the account's handle could not be verified. Show the DID instead. */
  handle: string | null
  /** The account's most recent save of the link. ISO 8601, UTC. */
  savedAt: string
}

export interface PopularLink {
  /** The original URL from the most recent save. */
  url: string
  pageTitle: string | null
  pageDescription: string | null
  /** At least two distinct accounts, most recent first. */
  savers: PopularSaver[]
}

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
  } | null
}

export interface SignInRequest {
  /** A handle or DID. */
  account: string
}

export interface SignInResponse {
  /** Where to send the browser. It comes back to Airloom afterwards. */
  url: string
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
  saverDescription: string | null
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
}

export interface FeedLink {
  /** The original URL from the newest activity. */
  url: string
  pageTitle: string | null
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
  account: { did: string; handle: string | null }
  /** True when the viewer follows the account. Otherwise the list has only its saves. */
  includesShares: boolean
}

export interface NewSaveRequest {
  url: string
  tags?: string[]
  title?: string
  description?: string
}

/** Fields left out stay as they are. Null or an empty string removes one. */
export interface EditSaveRequest {
  title?: string | null
  description?: string | null
}

export interface ErrorResponse {
  error:
    | 'index_not_ready'
    | 'not_found'
    | 'invalid_request'
    | 'unknown_handle'
    | 'signed_out'
    | 'writes_not_allowed'
    | 'wrong_origin'
    | 'upstream_failed'
    | 'internal'
  message: string
}
