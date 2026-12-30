import { APPVIEW_URL, AVATAR_HOST, AVATAR_KEEP_HOURS, AVATAR_WAIT_MS } from './config.ts'
import { fetchJson } from './guarded-fetch.ts'

/** The most accounts Bluesky describes in one request. */
const BATCH = 25
/** Bluesky's labels for pictures that apps should not show unasked. */
const HIDDEN_LABELS = new Set(['porn', 'sexual', 'nudity', 'graphic-media', '!hide', '!warn', '!takedown'])

/**
 * Looks up profile pictures from Bluesky and remembers them until the server stops. Pictures are
 * decoration: when one is late or missing, the account shows as a letter.
 */
export class AvatarFetcher {
  #known = new Map<string, { url: string | null; until: number }>()
  #fetching = new Map<string, Promise<void>>()
  #fetchJson: typeof fetchJson

  constructor(fetchProfiles = fetchJson) {
    this.#fetchJson = fetchProfiles
  }

  /** Picture URLs by DID, for as many accounts as answer in time. */
  async find(dids: Iterable<string>, waitMs = AVATAR_WAIT_MS): Promise<(did: string) => string | null> {
    const wanted = [...new Set(dids)]
    const missing = wanted.filter((did) => !this.#fetching.has(did) && !((this.#known.get(did)?.until ?? 0) > Date.now()))
    for (let i = 0; i < missing.length; i += BATCH) {
      const batch = missing.slice(i, i + BATCH)
      const fetching = this.#fetch(batch)
      for (const did of batch) this.#fetching.set(did, fetching)
    }
    const pending = new Set(wanted.map((did) => this.#fetching.get(did)).filter((fetching) => fetching !== undefined))
    if (pending.size > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([Promise.all(pending), new Promise((resolve) => (timer = setTimeout(resolve, waitMs)))])
      clearTimeout(timer)
    }
    return (did) => this.#known.get(did)?.url ?? null
  }

  async #fetch(dids: string[]): Promise<void> {
    const found = new Map<string, string>()
    try {
      const query = new URLSearchParams(dids.map((did) => ['actors', did]))
      const body = (await this.#fetchJson(`${APPVIEW_URL}/xrpc/app.bsky.actor.getProfiles?${query}`)) as any
      for (const profile of Array.isArray(body?.profiles) ? body.profiles : []) {
        const url = pictureOf(profile)
        if (url) found.set(profile.did, url)
      }
    } catch (err) {
      console.warn(`Could not look up profile pictures: ${err instanceof Error ? err.message : String(err)}`)
    }
    // Remember misses too, so an account with no picture isn't asked about every time.
    const until = Date.now() + AVATAR_KEEP_HOURS * 3_600_000
    for (const did of dids) {
      this.#known.set(did, { url: found.get(did) ?? null, until })
      this.#fetching.delete(did)
    }
  }
}

/** The small version of the picture in a profile from Bluesky, or null if it has none to show. */
export function pictureOf(profile: any): string | null {
  const url = profile?.avatar
  if (typeof url !== 'string' || !url.startsWith(`${AVATAR_HOST}/`)) return null
  const labels: any[] = Array.isArray(profile.labels) ? profile.labels : []
  if (labels.some((label) => HIDDEN_LABELS.has(label?.val))) return null
  return url.replace('/img/avatar/', '/img/avatar_thumbnail/')
}
