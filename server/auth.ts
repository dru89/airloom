// Everything about who is signed in. Routes ask for the current DID and nothing else, so that
// iOS tokens can be added here alone.
import { createHash, randomBytes } from 'node:crypto'
import { isDidString, isHandleString } from '@atproto/lex'
import { NodeOAuthClient, OAuthCallbackError, type OAuthSession, requestLocalLock } from '@atproto/oauth-client-node'
import type { Database } from 'better-sqlite3'
import { SESSION_DAYS } from './config.ts'
import { standardGuardedFetch } from './guarded-fetch.ts'
import { resolveHandle } from './identity.ts'
import { Members } from './members.ts'
import { clientMetadata, keyset } from './oauth-client.ts'
import { BOOKMARK } from './records.ts'

const STATE_MAX_AGE_MS = 3_600_000

export class UnknownHandleError extends Error {}
export class SignInCancelledError extends Error {}
/** The account is real, but there is no room for it yet. */
export class NotMemberError extends Error {
  /** The day to come back, or null if nobody new is getting in. */
  until: string | null
  constructor(until: string | null) {
    super('Waiting to join')
    this.until = until
  }
}

export interface AuthOptions {
  fetch?: typeof globalThis.fetch
  resolveHandle?: (handle: string) => Promise<string | null>
  members?: Members
}

export type Auth = ReturnType<typeof createAuth>

export function createAuth(db: Database, options: AuthOptions = {}) {
  const { fetch = standardGuardedFetch, resolveHandle: resolve = resolveHandle, members = new Members(db) } = options
  const client = new NodeOAuthClient({
    clientMetadata,
    keyset,
    // Hosts named by a DID document or an auth server go through the guarded fetch.
    fetch,
    safeFetch: fetch,
    handleResolver: { resolve: async (handle) => (await resolve(handle)) as `did:plc:${string}` | null },
    requestLock: requestLocalLock,
    stateStore: {
      get: (key) => read(db.prepare('SELECT value FROM oauth_state WHERE key = ?').pluck().get(key)),
      set: (key, value) => {
        db.prepare('DELETE FROM oauth_state WHERE created_at < ?').run(new Date(Date.now() - STATE_MAX_AGE_MS).toISOString())
        db.prepare('INSERT OR REPLACE INTO oauth_state VALUES (?, ?, ?)').run(key, JSON.stringify(value), new Date().toISOString())
      },
      del: (key) => void db.prepare('DELETE FROM oauth_state WHERE key = ?').run(key),
    },
    sessionStore: {
      get: (did) => read(db.prepare('SELECT value FROM oauth_session WHERE did = ?').pluck().get(did)),
      set: (did, value) => void db.prepare('INSERT OR REPLACE INTO oauth_session VALUES (?, ?)').run(did, JSON.stringify(value)),
      del: (did) => void db.prepare('DELETE FROM oauth_session WHERE did = ?').run(did),
    },
  })

  /** Sign-ins being finished, whose OAuth session has no browser yet. */
  let finishing = 0

  return {
    /**
     * Starts a sign-in. Send the browser to `url`, and keep `ticket` in that browser: the
     * callback needs it, so nobody can sign you in to their account with a link.
     */
    async startSignIn(account: string): Promise<{ url: string; ticket: string }> {
      const input = account.trim().replace(/^@/, '').toLowerCase()
      const did = isDidString(input) ? input : isHandleString(input) ? await resolve(input) : null
      if (!did) throw new UnknownHandleError(`No account found for ${input}`)
      const ticket = randomToken()
      const url = await client.authorize(input, { state: ticket })
      return { url: url.href, ticket }
    },

    members,

    /** Finishes a sign-in and returns the token that identifies this browser from now on. */
    async finishSignIn(params: URLSearchParams, ticket: string | undefined): Promise<{ did: string; token: string }> {
      const state = params.get('state')
      const stored = state === null ? null : db.prepare<[string], string>('SELECT value FROM oauth_state WHERE key = ?').pluck().get(state)
      // Checked before the code is exchanged, so a stranger's sign-in never completes.
      if (!stored || !ticket || JSON.parse(stored).appState !== ticket) throw new Error('This sign-in was not started in this browser')
      finishing++
      try {
        const { session } = await client.callback(params).catch((err: unknown) => {
          if (err instanceof OAuthCallbackError && err.params.get('error') === 'access_denied') throw new SignInCancelledError()
          throw err
        })
        if (!canUpdateSaves((await session.getTokenInfo(false)).scope)) throw new Error('The account’s server did not grant what was asked for')
        const admission = members.ask(session.did)
        if (!admission.isMember) {
          // Signing in proved whose account it is. Until there is room, its tokens are no use to us.
          await client.revoke(session.did).catch((err: unknown) => console.warn(`Could not end a sign-in: ${String(err)}`))
          throw new NotMemberError(admission.until)
        }
        const token = randomToken()
        const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString()
        db.prepare('INSERT INTO browser_session VALUES (?, ?, ?)').run(hash(token), session.did, expiresAt)
        return { did: session.did, token }
      } finally {
        finishing--
      }
    },

    /**
     * The signed-in account, or null. Also null once its OAuth session has ended, or if that began
     * before Strandline asked to update saves, since the account's server would refuse to renew it.
     */
    didFor(token: string | undefined): string | null {
      if (!token) return null
      const found = db
        .prepare<[string, string], { did: string; scope: string | null }>(
          `SELECT did, value ->> '$.tokenSet.scope' AS scope FROM browser_session JOIN oauth_session USING (did)
           WHERE token_hash = ? AND expires_at > ?`,
        )
        .get(hash(token), new Date().toISOString())
      return found && canUpdateSaves(found.scope) ? found.did : null
    },

    async signOut(token: string): Promise<void> {
      const did = db
        .prepare<[string], string>('DELETE FROM browser_session WHERE token_hash = ? RETURNING did')
        .pluck()
        .get(hash(token))
      if (!did) return
      const elsewhere = db.prepare('SELECT 1 FROM browser_session WHERE did = ? AND expires_at > ?').get(did, new Date().toISOString())
      if (!elsewhere) await client.revoke(did)
    },

    /**
     * Forgets sign-ins that have run out, and tokens no browser can use any more. Returns whether any account is no longer signed in.
     */
    endExpired(): boolean {
      if (finishing > 0) return false // the next check will do
      db.prepare('DELETE FROM browser_session WHERE expires_at <= ?').run(new Date().toISOString())
      return db.prepare('DELETE FROM oauth_session WHERE did NOT IN (SELECT did FROM browser_session)').run().changes > 0
    },

    /** What a hosted server publishes about itself: who it is, and the public half of its key. */
    published: { metadata: client.clientMetadata, jwks: client.jwks },

    /** For server/repo.ts only, which checks the allowlist first. */
    oauthSession: (did: string): Promise<OAuthSession> => client.restore(did),

    signedInDids: () => signedInDids(db),
  }
}

export function signedInDids(db: Database): string[] {
  return db
    .prepare<[string], string>('SELECT did FROM oauth_session WHERE did IN (SELECT did FROM browser_session WHERE expires_at > ?)')
    .pluck()
    .all(new Date().toISOString())
}

function canUpdateSaves(scope: string | null): boolean {
  return (scope ?? '').split(' ').some((each) => {
    const [name, actions] = each.split('?')
    return name === `repo:${BOOKMARK}` && (actions === undefined || new URLSearchParams(actions).getAll('action').includes('update'))
  })
}

function read(value: unknown) {
  return typeof value === 'string' ? JSON.parse(value) : undefined
}

function randomToken(): string {
  return randomBytes(32).toString('base64url')
}

function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}
