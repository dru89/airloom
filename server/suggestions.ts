import type { AccountSuggestion } from '../shared/api.ts'
import { pictureOf } from './avatars.ts'
import { APPVIEW_URL, SUGGESTIONS_MAX } from './config.ts'
import { fetchJson } from './guarded-fetch.ts'

/** The longest a handle can be. */
const HANDLE_MAX = 253

/**
 * Accounts whose handle or name fits what someone has typed so far, best first, from Bluesky.
 * They only save typing, so when Bluesky doesn't answer there are none.
 */
export async function suggestAccounts(typed: string, search = fetchJson): Promise<AccountSuggestion[]> {
  const query = typed.trim().replace(/^@/, '')
  if (!query || query.length > HANDLE_MAX || query.startsWith('did:')) return []
  try {
    const params = new URLSearchParams({ q: query, limit: String(SUGGESTIONS_MAX) })
    const body = (await search(`${APPVIEW_URL}/xrpc/app.bsky.actor.searchActorsTypeahead?${params}`)) as any
    const actors: any[] = Array.isArray(body?.actors) ? body.actors : []
    return actors
      // Bluesky says "handle.invalid" for one it could not verify, which nobody can sign in with.
      .filter((actor) => typeof actor?.did === 'string' && typeof actor.handle === 'string' && actor.handle !== 'handle.invalid')
      .slice(0, SUGGESTIONS_MAX)
      .map((actor) => ({
        did: actor.did,
        handle: actor.handle,
        displayName: (typeof actor.displayName === 'string' && actor.displayName.trim()) || null,
        avatarUrl: pictureOf(actor),
      }))
  } catch (err) {
    console.warn(`Could not suggest accounts: ${err instanceof Error ? err.message : String(err)}`)
    return []
  }
}
