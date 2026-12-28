import { XrpcError } from '@atproto/lex'
import { serveStatic } from '@hono/node-server/serve-static'
import { type Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { secureHeaders } from 'hono/secure-headers'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type {
  AccountResponse, DomainResponse, EditSaveRequest, ErrorResponse, FeedResponse, Me, NewSaveRequest, PopularResponse, SavesResponse,
  SignInRequest, SignInResponse,
} from '../shared/api.ts'
import { ensureAccount, findAccount, getAccount } from './accounts.ts'
import { type Auth, SignInCancelledError, UnknownHandleError } from './auth.ts'
import { refreshIdentity } from './backfill.ts'
import { HOST, ORIGIN, POPULAR_WINDOW_DAYS, PORT, SESSION_DAYS, TITLE_WAIT_MS, WRITE_ALLOWLIST } from './config.ts'
import type { Db } from './db.ts'
import { parseDomain } from './domain.ts'
import { countLinks, type FeedPage, foldedLinks, follows, friendsFeed, listLinks, readingProgress } from './feed.ts'
import type { PageFetcher } from './pages.ts'
import { popularLinks } from './popular.ts'
import { openRepo, WriteNotAllowedError } from './repo.ts'
import { countSaves, createSave, deleteSave, editSave, InvalidSaveError, listSaves, SaveNotFoundError } from './saves.ts'

const SESSION_COOKIE = 'airloom_session'
const SIGN_IN_COOKIE = 'airloom_sign_in'
const COOKIE = { httpOnly: true, sameSite: 'Lax', path: '/' } as const

class ApiError extends Error {
  status: ContentfulStatusCode
  code: ErrorResponse['error']
  constructor(status: ContentfulStatusCode, code: ErrorResponse['error'], message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export interface AppOptions {
  /** Returns null while the index is being rebuilt. */
  getDb: () => Db | null
  pages: PageFetcher
  auth: Auth
  /** Called after an account signs in or out. */
  onViewersChanged?: () => void
  allowlist?: ReadonlySet<string>
  lookUpAccount?: typeof refreshIdentity
}

export function createApp({ getDb, pages, auth, onViewersChanged = () => {}, allowlist = WRITE_ALLOWLIST, lookUpAccount = refreshIdentity }: AppOptions): Hono {
  const app = new Hono()
  app.use(
    secureHeaders({
      // React sets style attributes from script, which style-src does not cover.
      contentSecurityPolicy: { defaultSrc: ["'self'"], baseUri: ["'none'"], frameAncestors: ["'none'"] },
      referrerPolicy: 'no-referrer',
      strictTransportSecurity: false,
    }),
  )
  app.use(async (c, next) => {
    // The cookie would be set on 127.0.0.1 and never sent to localhost.
    const url = new URL(c.req.url)
    if (url.hostname === 'localhost' && c.req.method === 'GET') return c.redirect(`http://${HOST}:${PORT}${url.pathname}${url.search}`)
    await next()
  })
  app.use('/api/*', async (c, next) => {
    // Other sites can make a browser send requests here, but can't hide where they came from.
    if (!['GET', 'HEAD'].includes(c.req.method) && c.req.header('origin') !== ORIGIN) {
      throw new ApiError(403, 'wrong_origin', `Open Airloom at ${ORIGIN}`)
    }
    await next()
  })
  app.use('/api/*', bodyLimit({
    maxSize: 100_000,
    onError: () => {
      throw new ApiError(413, 'invalid_request', 'That is too long')
    },
  }))

  function index(): Db {
    const db = getDb()
    if (!db) throw new ApiError(503, 'index_not_ready', 'Airloom is reading saves from the network. This takes a few minutes.')
    return db
  }
  const currentDid = (c: Context) => auth.didFor(getCookie(c, SESSION_COOKIE))
  function requireDid(c: Context): string {
    const did = currentDid(c)
    if (!did) throw new ApiError(401, 'signed_out', 'Sign in first')
    return did
  }

  /** Reads a list, giving titles it lacks a moment to arrive. */
  async function withTitles<T>(read: (db: Db) => T, linksIn: (list: T) => { id: number; url: string }[]): Promise<{ list: T; titlesPending: boolean }> {
    const list = read(index())
    if (!pages.request(index(), linksIn(list))) return { list, titlesPending: false }
    await pages.settled(linksIn(list), TITLE_WAIT_MS)
    const latest = read(index()) // a rebuild may have begun meanwhile
    return { list: latest, titlesPending: pages.request(index(), linksIn(latest)) }
  }

  app.get('/api/popular', async (c) => {
    const { list: links, titlesPending } = await withTitles(popularLinks, (list) => list)
    return c.json<PopularResponse>({
      windowDays: POPULAR_WINDOW_DAYS,
      links: links.map(({ url, pageTitle, pageDescription, savers }) => ({ url, pageTitle, pageDescription, savers })),
      titlesPending,
    })
  })

  app.get('/api/me', async (c) => {
    const did = currentDid(c)
    if (!did) return c.json<Me>({ account: null })
    const db = getDb()
    // The index only knows accounts that have saved something.
    if (db && !getAccount(db, did)?.handle) {
      ensureAccount(db, did)
      await lookUpAccount(db, did)
    }
    const latest = getDb()
    const handle = (latest && getAccount(latest, did)?.handle) ?? null
    return c.json<Me>({ account: { did, handle, canWrite: allowlist.has(did) } })
  })

  app.post('/api/login', async (c) => {
    const { account } = await readJson<SignInRequest>(c, { account: 'string' }, ['account'])
    const { url, ticket } = await auth.startSignIn(account).catch((err: unknown) => {
      if (err instanceof UnknownHandleError) throw new ApiError(400, 'unknown_handle', err.message)
      console.warn(`Could not start a sign-in: ${describe(err)}`)
      throw new ApiError(502, 'upstream_failed', 'Could not reach that account’s server. Try again in a moment.')
    })
    setCookie(c, SIGN_IN_COOKIE, ticket, { ...COOKIE, maxAge: 3_600 })
    return c.json<SignInResponse>({ url })
  })

  // A page load, not an API call, so problems are shown by the page it lands on.
  app.get('/api/oauth/callback', async (c) => {
    const ticket = getCookie(c, SIGN_IN_COOKIE)
    deleteCookie(c, SIGN_IN_COOKIE, COOKIE)
    try {
      const { token } = await auth.finishSignIn(new URL(c.req.url).searchParams, ticket)
      onViewersChanged()
      setCookie(c, SESSION_COOKIE, token, { ...COOKIE, maxAge: SESSION_DAYS * 86_400 })
      return c.redirect('/saves')
    } catch (err) {
      if (err instanceof SignInCancelledError) return c.redirect('/saves')
      console.warn(`Sign-in failed: ${describe(err)}`)
      return c.redirect('/saves?sign-in=failed')
    }
  })

  app.post('/api/logout', async (c) => {
    const token = getCookie(c, SESSION_COOKIE)
    deleteCookie(c, SESSION_COOKIE, COOKIE)
    if (token) await auth.signOut(token)
    onViewersChanged()
    return c.body(null, 204)
  })

  async function feedResponse(read: (db: Db) => FeedPage, reading: (db: Db) => FeedResponse['reading']): Promise<FeedResponse> {
    const { list, titlesPending } = await withTitles(read, ({ links }) => links)
    return {
      links: list.links.map(({ url, pageTitle, activity, more }) => ({ url, pageTitle, activity, more })),
      cursor: list.cursor,
      titlesPending,
      reading: reading(index()),
    }
  }

  app.get('/api/feed', async (c) => {
    const did = requireDid(c)
    return c.json<FeedResponse>(await feedResponse((db) => friendsFeed(db, did, c.req.query('cursor')), (db) => readingProgress(db, did)))
  })

  app.get('/api/feed/more', async (c) => {
    const viewer = requireDid(c)
    const [did, after] = [c.req.query('account'), c.req.query('after')]
    if (!did || !after) throw new ApiError(400, 'invalid_request', 'account and after are required')
    return c.json<FeedResponse>(await feedResponse((db) => foldedLinks(db, viewer, { did, after }, c.req.query('cursor')), () => null))
  })

  app.get('/api/domains/:domain', (c) => {
    const domain = readDomain(c.req.param('domain'))
    const did = currentDid(c)
    const db = index()
    const lists: DomainResponse['lists'] = [{ list: 'everyone', count: countLinks(db, { domain, shares: false }) }]
    if (did) {
      lists.push({ list: 'friends', count: countLinks(db, { domain, followedBy: did, shares: true }) })
      lists.push({ list: 'you', count: countSaves(db, did, domain) })
    }
    const asked = lists.find(({ list }) => list === c.req.query('list'))
    const open = [asked, ...lists].find((entry) => entry && entry.count > 0)?.list ?? 'everyone'
    return c.json<DomainResponse>({ domain, lists, open, reading: did ? readingProgress(db, did) : null })
  })

  app.get('/api/domains/:domain/links', async (c) => {
    const domain = readDomain(c.req.param('domain'))
    const list = c.req.query('list') ?? 'everyone'
    const cursor = c.req.query('cursor')
    if (list === 'friends') {
      const did = requireDid(c)
      const read = (db: Db) => listLinks(db, { domain, followedBy: did, shares: true }, cursor)
      return c.json<FeedResponse>(await feedResponse(read, (db) => readingProgress(db, did)))
    }
    if (list !== 'everyone') throw new ApiError(400, 'invalid_request', 'list must be everyone or friends')
    return c.json<FeedResponse>(await feedResponse((db) => listLinks(db, { domain, shares: false }, cursor), () => null))
  })

  app.get('/api/accounts/:account', async (c) => {
    const viewer = currentDid(c)
    const db = index()
    const account = findAccount(db, c.req.param('account'))
    if (!account) throw new ApiError(404, 'not_found', 'Airloom has nothing from that account')
    const includesShares = viewer !== null && follows(db, viewer, account.did)
    const read = (latest: Db) => listLinks(latest, { by: account.did, shares: includesShares }, c.req.query('cursor'))
    return c.json<AccountResponse>({
      account: { did: account.did, handle: account.handle },
      includesShares,
      ...(await feedResponse(read, (latest) => (includesShares ? readingProgress(latest, viewer) : null))),
    })
  })

  app.get('/api/saves', async (c) => {
    const did = requireDid(c)
    const only = c.req.query('domain')
    const domain = only === undefined ? undefined : readDomain(only)
    const { list, titlesPending } = await withTitles(
      (db) => listSaves(db, did, { cursor: c.req.query('cursor'), domain }),
      ({ untitled }) => untitled,
    )
    return c.json<SavesResponse>({ saves: list.saves, cursor: list.cursor, titlesPending })
  })

  app.post('/api/saves', async (c) => {
    const did = requireDid(c)
    const input = await readJson<NewSaveRequest>(c, { url: 'string', title: 'string', description: 'string', tags: 'strings' }, ['url'])
    index()
    const rkey = await createSave(await openRepo(auth, did, allowlist), getDb, input)
    return c.json({ rkey }, 201)
  })

  app.patch('/api/saves/:rkey', async (c) => {
    const did = requireDid(c)
    const input = await readJson<EditSaveRequest>(c, { title: 'string?', description: 'string?' })
    index()
    await editSave(await openRepo(auth, did, allowlist), getDb, readKey(c), input)
    return c.body(null, 204)
  })

  app.delete('/api/saves/:rkey', async (c) => {
    const did = requireDid(c)
    index()
    await deleteSave(await openRepo(auth, did, allowlist), getDb, readKey(c))
    return c.body(null, 204)
  })

  app.all('/api/*', () => {
    throw new ApiError(404, 'not_found', 'No such route')
  })
  for (const page of ['/saves', '/friends', '/domain/:domain', '/account/:account']) app.get(page, serveStatic({ path: './dist/index.html' }))
  app.use(serveStatic({ root: './dist' }))

  app.onError((err, c) => {
    const { status, code, message } = toApiError(err, () => {
      const token = getCookie(c, SESSION_COOKIE)
      return token !== undefined && auth.didFor(token) === null
    })
    if (!(err instanceof ApiError) && status >= 500) console.error(`${c.req.method} ${c.req.path} failed:`, err)
    return c.json<ErrorResponse>({ error: code, message }, status)
  })
  return app
}

function toApiError(err: unknown, sessionEnded: () => boolean): ApiError {
  if (err instanceof ApiError) return err
  if (err instanceof WriteNotAllowedError) {
    return new ApiError(403, 'writes_not_allowed', 'Airloom is not allowed to write to this account. Add its DID to WRITE_ALLOWLIST.')
  }
  if (err instanceof InvalidSaveError) return new ApiError(400, 'invalid_request', err.message)
  if (err instanceof SaveNotFoundError) return new ApiError(404, 'not_found', err.message)
  // The OAuth client drops a session the account's server no longer accepts.
  if (sessionEnded()) return new ApiError(401, 'signed_out', 'Your sign-in has ended. Sign in again.')
  if (err instanceof XrpcError) {
    return new ApiError(502, 'upstream_failed', 'Your account’s server did not accept that. Try again in a moment.')
  }
  return new ApiError(500, 'internal', 'Something went wrong in Airloom. The terminal has the details.')
}

type FieldType = 'string' | 'string?' | 'strings'

/** The named fields of a JSON body, each checked. `string?` may also be null. */
async function readJson<T>(c: Context, fields: Record<keyof T & string, FieldType>, required: (keyof T & string)[] = []): Promise<T> {
  const body: unknown = await c.req.json().catch(() => null)
  if (typeof body !== 'object' || body === null) throw new ApiError(400, 'invalid_request', 'Send a JSON object')
  const picked: Record<string, unknown> = {}
  for (const [name, type] of Object.entries<FieldType>(fields)) {
    const value = (body as Record<string, unknown>)[name]
    if (value === undefined && !required.includes(name as keyof T & string)) continue
    const ok =
      type === 'strings'
        ? Array.isArray(value) && value.every((item) => typeof item === 'string')
        : typeof value === 'string' || (type === 'string?' && value === null)
    if (!ok) throw new ApiError(400, 'invalid_request', `${name} is missing or has the wrong type`)
    picked[name] = value
  }
  return picked as T
}

function readDomain(text: string): string {
  const domain = parseDomain(text)
  if (!domain) throw new ApiError(400, 'invalid_request', 'That is not a domain')
  return domain
}

function readKey(c: Context): string {
  const rkey = c.req.param('rkey') ?? ''
  if (!/^[a-zA-Z0-9._:~-]{1,512}$/.test(rkey)) throw new ApiError(404, 'not_found', 'No such save')
  return rkey
}

function describe(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err)
}
