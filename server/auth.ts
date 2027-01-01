// Everything about who is signed in. Routes ask for the current DID and nothing else, so that
// iOS tokens can be added here alone.
import { createHash, randomBytes } from 'node:crypto'
import { isDidString, isHandleString } from '@atproto/lex'
import { NodeOAuthClient, OAuthCallbackError, type OAuthSession, requestLocalLock } from '@atproto/oauth-client-node'
import type { Database } from 'better-sqlite3'
import { APP_CODE_MS, SESSION_DAYS } from './config.ts'
import { standardGuardedFetch } from './guarded-fetch.ts'
import { resolveHandle } from './identity.ts'
import { Members } from './members.ts'
import { clientMetadata, keyset } from './oauth-client.ts'
import { BOOKMARK } from './records.ts'

const STATE_MAX_AGE_MS = 3_600_000
/** Marks a sign-in the iOS app started. What follows is its challenge. A browser's ticket has no colon. */
const FROM_APP = 'app:'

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

  async function authorize(account: string, state: string): Promise<string> {
    const input = account.trim().replace(/^@/, '').toLowerCase()
    const did = isDidString(input) ? input : isHandleString(input) ? await resolve(input) : null
    if (!did) throw new UnknownHandleError(`No account found for ${input}`)
    return (await client.authorize(input, { state })).href
  }

  /** What a sign-in was started with, or null if it is unknown or has been finished. */
  function startedWith(params: URLSearchParams): string | null {
    const state = params.get('state')
    const stored = state === null ? null : db.prepare<[string], string>('SELECT value FROM oauth_state WHERE key = ?').pluck().get(state)
    return stored ? JSON.parse(stored).appState : null
  }

  const challengeIn = (params: URLSearchParams) => {
    const started = startedWith(params)
    return started?.startsWith(FROM_APP) ? started.slice(FROM_APP.length) : null
  }

  /** Exchanges the code from the account's server, and hands over the account if it may come in. */
  async function finish<T>(params: URLSearchParams, signedIn: (did: string) => T): Promise<T> {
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
      return signedIn(session.did)
    } finally {
      finishing--
    }
  }

  function newSession(did: string): string {
    const token = randomToken()
    db.prepare('INSERT INTO browser_session VALUES (?, ?, ?)').run(hash(token), did, after(SESSION_DAYS * 86_400_000))
    return token
  }

  return {
    /**
     * Starts a sign-in. Send the browser to `url`, and keep `ticket` in that browser: the
     * callback needs it, so nobody can sign you in to their account with a link.
     */
    async startSignIn(account: string): Promise<{ url: string; ticket: string }> {
      const ticket = randomToken()
      return { url: await authorize(account, ticket), ticket }
    },

    /** The same for the iOS app. `challenge` is the hash of a secret it keeps, and takes the ticket's place. */
    startAppSignIn: (account: string, challenge: string): Promise<string> => authorize(account, FROM_APP + challenge),

    /** Whether the callback with these parameters ends a sign-in that the iOS app started. */
    isFromApp: (params: URLSearchParams): boolean => challengeIn(params) !== null,

    members,

    /** Finishes a sign-in and returns the token that identifies this browser from now on. */
    async finishSignIn(params: URLSearchParams, ticket: string | undefined): Promise<string> {
      // Checked before the code is exchanged, so a stranger's sign-in never completes.
      if (!ticket || ticket.startsWith(FROM_APP) || startedWith(params) !== ticket) throw new Error('This sign-in was not started in this browser')
      return finish(params, newSession)
    },

    /**
     * Finishes a sign-in the iOS app started, and returns a code for the app to collect it with. The
     * browser it ran in may not be the app's, so what goes through it is no use without the secret.
     */
    async finishAppSignIn(params: URLSearchParams): Promise<string> {
      const challenge = challengeIn(params)
      if (challenge === null) throw new Error('This sign-in was not started in the app')
      return finish(params, (did) => {
        const code = randomToken()
        db.prepare('INSERT INTO app_sign_in VALUES (?, ?, ?, ?)').run(hash(code), did, challenge, after(APP_CODE_MS))
        return code
      })
    },

    /** Exchanges that code for the app's token. Null if it was used, ran out, or belongs to another secret, and then it is spent. */
    collectAppSignIn(code: string, secret: string): string | null {
      const found = db
        .prepare<[string], { did: string; challenge: string; expires_at: string }>('DELETE FROM app_sign_in WHERE code_hash = ? RETURNING did, challenge, expires_at')
        .get(hash(code))
      if (!found || found.expires_at <= new Date().toISOString() || found.challenge !== challengeFor(secret)) return null
      return newSession(found.did)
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
      const now = new Date().toISOString()
      const elsewhere = db
        .prepare('SELECT 1 FROM browser_session WHERE did = ? AND expires_at > ? UNION ALL SELECT 1 FROM app_sign_in WHERE did = ? AND expires_at > ?')
        .get(did, now, did, now)
      if (!elsewhere) await client.revoke(did)
    },

    /**
     * Forgets sign-ins that have run out, and tokens no browser can use any more. Returns whether any account is no longer signed in.
     */
    endExpired(): boolean {
      if (finishing > 0) return false // the next check will do
      const now = new Date().toISOString()
      for (const table of ['browser_session', 'app_sign_in']) db.prepare(`DELETE FROM ${table} WHERE expires_at <= ?`).run(now)
      return db.prepare('DELETE FROM oauth_session WHERE did NOT IN (SELECT did FROM browser_session UNION SELECT did FROM app_sign_in)').run().changes > 0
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

const after = (ms: number) => new Date(Date.now() + ms).toISOString()

/** What the iOS app sends at the start, so that it can prove at the end that it was the one. */
export function challengeFor(secret: string): string {
  return createHash('sha256').update(secret).digest('base64url')
}

function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}
