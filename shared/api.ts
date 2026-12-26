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

export interface ErrorResponse {
  error: 'index_not_ready' | 'not_found'
  message: string
}
