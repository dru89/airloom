import { XrpcError } from '@atproto/lex'
import { readFile } from 'node:fs/promises'
import { serveStatic } from '@hono/node-server/serve-static'
import { type Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { compress } from 'hono/compress'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { secureHeaders } from 'hono/secure-headers'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type {
  AccountResponse, AppSessionRequest, AppSessionResponse, AppSignInRequest, DomainResponse, EditSaveRequest, ErrorResponse, FeedResponse, HealthResponse, Me, NewSaveRequest, PopularResponse, SavesResponse,
  SignInRequest, SignInResponse, SuggestionsResponse, TagsResponse,
} from '../shared/api.ts'
import { POPULAR_IN_PAGE } from '../shared/api.ts'
import { ensureAccount, findAccount, getAccount } from './accounts.ts'
import { type Auth, NotMemberError, SignInCancelledError, UnknownHandleError } from './auth.ts'
import type { AvatarFetcher } from './avatars.ts'
import { refreshIdentity } from './backfill.ts'
import {
  API_LIMIT, APP_RETURN_PATH, APP_RETURN_URL, AVATAR_HOST, AVATAR_WAIT_MS, BOT_LIMIT, HEALTHY_CURSOR_MS, IOS_APP_ID, IS_HOSTED, ORIGIN, PAGE_AVATAR_WAIT_MS, POPULAR_KEEP_MS, POPULAR_WINDOW_DAYS, SAVE_TITLE_WAIT_MS, SESSION_DAYS, SIGN_IN_LIMIT, SIGNED_OUT_LIMIT, SIGNED_OUT_TITLES, TITLE_WAIT_MS, WRITE_LIST,
} from './config.ts'
import { loadCursor, SAVES_STREAM } from './cursor.ts'
import type { Db } from './db.ts'
import { parseDomain } from './domain.ts'
import { countLinks, type FeedPage, foldedLinks, follows, friendsFeed, listLinks, readingProgress } from './feed.ts'
import { normalizeUrl } from './normalize-url.ts'
import { JWKS_PATH, METADATA_PATH } from './oauth-client.ts'
import { type PageFetcher, tidy } from './pages.ts'
import { popularLinks, type RankedLink } from './popular.ts'
import { RateLimit, visitorAt } from './rate-limit.ts'
import { openRepo, WriteNotAllowedError } from './repo.ts'
import { hiddenKey, isHiddenAccount } from './hidden.ts'
import type { WriteList } from './settings.ts'
import { suggestAccounts } from './suggestions.ts'
import { countSaves, createSave, deleteSave, editSave, InvalidSaveError, listSaves, listTags, SaveNotFoundError } from './saves.ts'
import { type Counted, isNamedBot, isPageView, type Usage } from './usage.ts'

const SESSION_COOKIE = 'strandline_session'
const SIGN_IN_COOKIE = 'strandline_sign_in'
/** Where to go after signing in. */
const RETURN_COOKIE = 'strandline_return'
/** The pages, each a full load, and what to count them as. */
const PAGE_ROUTES: Record<string, Counted> = {
  '/': 'view:popular',
  '/saves': 'view:saves',
  '/friends': 'view:friends',
  '/domain/:domain': 'view:domain',
  '/account/:account': 'view:account',
  '/privacy': 'view:privacy',
}
const COOKIE = { httpOnly: true, sameSite: 'Lax', path: '/', secure: IS_HOSTED } as const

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
  usage: Usage
  /** Left out in tests, where every account shows as a letter. */
  avatars?: AvatarFetcher
  /** The address a request came from. Left out in tests, where nobody is limited. */
  addressOf?: (c: Context) => string | undefined
  /** Called after an account signs in or out. */
  onViewersChanged?: () => void
  allowlist?: WriteList
  lookUpAccount?: typeof refreshIdentity
  /** The page every address in the app loads. */
  readPage?: () => Promise<string>
}

export function createApp({ getDb, pages, auth, usage, avatars, addressOf, onViewersChanged = () => {}, allowlist = WRITE_LIST, lookUpAccount = refreshIdentity, readPage = () => readFile('./dist/index.html', 'utf8') }: AppOptions): Hono {
  const app = new Hono()
  app.use(
    secureHeaders({
      // React sets style attributes from script, which style-src does not cover.
      contentSecurityPolicy: { defaultSrc: ["'self'"], imgSrc: ["'self'", AVATAR_HOST], baseUri: ["'none'"], frameAncestors: ["'none'"] },
      referrerPolicy: 'no-referrer',
      strictTransportSecurity: IS_HOSTED && 'max-age=31536000',
    }),
  )
  app.use(compress())
  // First, as whatever checks this may use another host name, and must never be refused for asking often.
  app.get('/api/health', (c) => {
    const db = getDb()
    if (!db) return c.json<HealthResponse>({ status: 'rebuilding', cursorAgeSeconds: null })
    const cursor = loadCursor(db, SAVES_STREAM)
    const ageMs = cursor ? Date.now() - Date.parse(cursor.updated_at) : Infinity
    const isHealthy = ageMs <= HEALTHY_CURSOR_MS
    return c.json<HealthResponse>(
      { status: isHealthy ? 'ok' : 'stream_stopped', cursorAgeSeconds: cursor ? Math.round(ageMs / 1_000) : null },
      isHealthy ? 200 : 503,
    )
  })
  app.use(async (c, next) => {
    // Cookies belong to one host. Here that is 127.0.0.1 and not localhost, and hosted it is one domain.
    const url = new URL(c.req.url)
    const isElsewhere = IS_HOSTED ? url.host !== new URL(ORIGIN).host : url.hostname === 'localhost'
    if (isElsewhere && c.req.method === 'GET') return c.redirect(ORIGIN + url.pathname + url.search)
    await next()
  })
  const visitorOf = (c: Context) => {
    const address = addressOf?.(c)
    return address === undefined ? null : visitorAt(address)
  }
  /** Limits each visitor, or whoever `whoOf` says a request counts against. Null is not limited. */
  const limitedTo = ({ max, windowMs }: typeof API_LIMIT, whoOf = visitorOf, problem = 'You’ve sent too many requests.') => {
    const limit = new RateLimit(max, windowMs)
    return async (c: Context, next: () => Promise<void>) => {
      const who = whoOf(c)
      const wait = who === null ? null : limit.take(who)
      if (wait !== null) {
        c.header('retry-after', String(wait))
        throw new ApiError(429, 'too_many_requests', `${problem} Try again in ${wait < 100 ? `${wait} seconds` : `${Math.ceil(wait / 60)} minutes`}.`)
      }
      await next()
    }
  }
  const [signedInLimit, signedOutLimit] = [limitedTo(API_LIMIT), limitedTo(SIGNED_OUT_LIMIT)]
  const botLimit = limitedTo(BOT_LIMIT, () => 'bots', 'All bots share one limit here, and it’s used up.')
  app.use('/api/*', (c, next) => {
    const limit = currentDid(c) ? signedInLimit : isNamedBot(c.req.raw.headers) ? botLimit : signedOutLimit
    return limit(c, next)
  })
  app.use('/api/*', async (c, next) => {
    // Other sites can make a browser send requests here, but can't hide where they came from. The iOS
    // app gives no origin. It needs none, since its requests go by a token and never by a cookie.
    const origin = c.req.header('origin')
    const isFromApp = origin === undefined && (bearerToken(c) !== undefined || c.req.path.startsWith('/api/app/'))
    if (!['GET', 'HEAD'].includes(c.req.method) && origin !== ORIGIN && !isFromApp) {
      throw new ApiError(403, 'wrong_origin', `Open Strandline at ${ORIGIN}`)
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
    if (!db) throw new ApiError(503, 'index_not_ready', 'Strandline is reading saves from the network. This takes a few minutes.')
    return db
  }
  const currentDid = (c: Context) => auth.didFor(tokenOf(c))
  function requireDid(c: Context): string {
    const did = currentDid(c)
    if (!did) throw new ApiError(401, 'signed_out', 'Sign in first')
    return did
  }

  const signedOutTitles = new RateLimit(SIGNED_OUT_TITLES.max, SIGNED_OUT_TITLES.windowMs)
  const always = () => true
  /** Anyone can open any number of pages, and each can name 50 sites we haven't read. */
  const mayFetchFor = (viewer: string | null) => (viewer ? always : () => signedOutTitles.take('everyone') === null)

  /** Reads a list, giving titles it lacks a moment to arrive. Those that `mayFetch` refuses stay missing. */
  async function withTitles<T>(
    read: (db: Db) => T,
    linksIn: (list: T) => { id: number; url: string }[],
    mayFetch: () => boolean = always,
    waitMs = TITLE_WAIT_MS,
  ): Promise<{ list: T; titlesPending: boolean }> {
    const list = read(index())
    if (!pages.request(index(), linksIn(list), mayFetch)) return { list, titlesPending: false }
    await pages.settled(linksIn(list), waitMs)
    const latest = read(index()) // a rebuild may have begun meanwhile
    return { list: latest, titlesPending: pages.request(index(), linksIn(latest), mayFetch) }
  }

  const picturesOf = async (dids: string[], waitMs = AVATAR_WAIT_MS) => (await avatars?.find(dids, waitMs)) ?? (() => null)

  let keptPopular: { db: Db; hidden: string; links: RankedLink[]; until: number } | null = null
  /** Popular as every signed-out visitor sees it. Kept for a while, unless titles are on their way or what is hidden changes. */
  async function signedOutPopular(waitMs?: number): Promise<{ list: RankedLink[]; titlesPending: boolean }> {
    const db = index()
    const hidden = hiddenKey(db) // before reading, in case it changes during the wait for titles
    if (keptPopular?.db === db && keptPopular.hidden === hidden && Date.now() < keptPopular.until) {
      return { list: keptPopular.links, titlesPending: false }
    }
    const latest = await withTitles((from) => popularLinks(from), (list) => list, always, waitMs)
    if (!latest.titlesPending) keptPopular = { db, hidden, links: latest.list, until: Date.now() + POPULAR_KEEP_MS }
    return latest
  }

  async function popularResponse({ list, titlesPending }: { list: RankedLink[]; titlesPending: boolean }, pictureWaitMs?: number): Promise<PopularResponse> {
    const avatarOf = await picturesOf(list.flatMap(({ savers }) => savers.map(({ did }) => did)), pictureWaitMs)
    return {
      windowDays: POPULAR_WINDOW_DAYS,
      links: list.map(({ url, pageTitle, pageDescription, savedByYou, savers }) => ({
        url,
        pageTitle,
        pageDescription,
        savedByYou,
        savers: savers.map((saver) => ({ ...saver, avatarUrl: avatarOf(saver.did) })),
      })),
      titlesPending,
    }
  }

  app.get('/api/popular', async (c) => {
    const from = c.req.query('from') ?? 'everyone'
    if (from !== 'everyone' && from !== 'friends') throw new ApiError(400, 'invalid_request', 'from must be everyone or friends')
    const onlyFollowed = from === 'friends'
    const viewer = onlyFollowed ? requireDid(c) : currentDid(c)
    const popular = viewer
      ? await withTitles((db) => popularLinks(db, Date.now(), viewer, { onlyFollowed }), (list) => list)
      : await signedOutPopular()
    return c.json<PopularResponse>(await popularResponse(popular))
  })

  /** Popular's page with its list inside, which saves a signed-out visitor a request. Null if the browser should ask for it. */
  async function pageWithPopular(c: Context): Promise<string | null> {
    if (currentDid(c) || !getDb()) return null
    try {
      const popular = await signedOutPopular(0)
      if (popular.titlesPending) return null
      return putInPage(await readPage(), POPULAR_IN_PAGE, await popularResponse(popular, PAGE_AVATAR_WAIT_MS))
    } catch (err) {
      console.warn(`Could not put Popular in its page: ${describe(err)}`)
      return null
    }
  }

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
    return c.json<Me>({ account: { did, handle, canWrite: allowlist.has(did), avatarUrl: (await picturesOf([did]))(did) } })
  })

  app.get('/api/suggestions', async (c) => c.json<SuggestionsResponse>({ accounts: await suggestAccounts(c.req.query('q') ?? '') }))

  const signInLimit = limitedTo(SIGN_IN_LIMIT)
  const notStarted = (err: unknown): never => {
    if (err instanceof UnknownHandleError) throw new ApiError(400, 'unknown_handle', err.message)
    console.warn(`Could not start a sign-in: ${describe(err)}`)
    throw new ApiError(502, 'upstream_failed', 'Strandline couldn’t reach that account’s server. Try again in a moment.')
  }

  app.post('/api/login', signInLimit, async (c) => {
    const { account, returnTo } = await readJson<SignInRequest>(c, { account: 'string', returnTo: 'string' }, ['account'])
    const { url, ticket } = await auth.startSignIn(account).catch(notStarted)
    setCookie(c, SIGN_IN_COOKIE, ticket, { ...COOKIE, maxAge: 3_600 })
    setCookie(c, RETURN_COOKIE, readPath(returnTo), { ...COOKIE, maxAge: 3_600 })
    return c.json<SignInResponse>({ url })
  })

  // These two never read or set a cookie. What ties them together is the app's secret.
  app.post('/api/app/login', signInLimit, async (c) => {
    const { account, challenge } = await readJson<AppSignInRequest>(c, { account: 'string', challenge: 'string' }, ['account', 'challenge'])
    if (!/^[\w-]{43}$/.test(challenge)) throw new ApiError(400, 'invalid_request', 'challenge must be a SHA-256 hash as base64url')
    return c.json<SignInResponse>({ url: await auth.startAppSignIn(account, challenge).catch(notStarted) })
  })

  app.post('/api/app/session', async (c) => {
    const { code, secret } = await readJson<AppSessionRequest>(c, { code: 'string', secret: 'string' }, ['code', 'secret'])
    const token = auth.collectAppSignIn(code, secret)
    if (!token) throw new ApiError(400, 'sign_in_expired', 'That sign-in has run out. Sign in again.')
    usage.count('sign_in')
    onViewersChanged()
    c.header('cache-control', 'no-store')
    return c.json<AppSessionResponse>({ token })
  })

  /** Why a sign-in failed, in the words a page or the app reads from its address. */
  function whyNot(err: unknown): Record<string, string> {
    if (err instanceof SignInCancelledError) return { 'sign-in': 'cancelled' }
    if (err instanceof NotMemberError) return { 'sign-in': 'waiting', ...(err.until && { until: err.until }) }
    console.warn(`Sign-in failed: ${describe(err)}`)
    return { 'sign-in': 'failed' }
  }

  // A page load, not an API call, so problems are shown by the page it lands on.
  app.get('/api/oauth/callback', async (c) => {
    const params = new URL(c.req.url).searchParams
    if (auth.isFromApp(params)) {
      const result = await auth.finishAppSignIn(params).then((code) => ({ code }), whyNot)
      return c.redirect(`${APP_RETURN_URL}?${new URLSearchParams(result)}`)
    }
    const ticket = getCookie(c, SIGN_IN_COOKIE)
    deleteCookie(c, SIGN_IN_COOKIE, COOKIE)
    const page = readPath(getCookie(c, RETURN_COOKIE))
    deleteCookie(c, RETURN_COOKIE, COOKIE)
    try {
      const token = await auth.finishSignIn(params, ticket)
      usage.count('sign_in')
      onViewersChanged()
      setCookie(c, SESSION_COOKIE, token, { ...COOKIE, maxAge: SESSION_DAYS * 86_400 })
      return c.redirect(page)
    } catch (err) {
      if (err instanceof SignInCancelledError) return c.redirect(page)
      return c.redirect(`${page}${page.includes('?') ? '&' : '?'}${new URLSearchParams(whyNot(err))}`)
    }
  })

  app.post('/api/logout', async (c) => {
    const token = tokenOf(c)
    if (bearerToken(c) === undefined) deleteCookie(c, SESSION_COOKIE, COOKIE)
    if (token) await auth.signOut(token)
    onViewersChanged()
    return c.body(null, 204)
  })

  async function feedResponse(viewer: string | null, read: (db: Db) => FeedPage, reading: (db: Db) => FeedResponse['reading']): Promise<FeedResponse> {
    const { list, titlesPending } = await withTitles(read, ({ links }) => links, mayFetchFor(viewer))
    const avatarOf = await picturesOf(list.links.flatMap(({ activity }) => activity.map(({ did }) => did)))
    return {
      links: list.links.map(({ url, pageTitle, savedByYou, activity, more }) => ({
        url,
        pageTitle,
        savedByYou,
        activity: activity.map((each) => ({ ...each, avatarUrl: avatarOf(each.did) })),
        more,
      })),
      cursor: list.cursor,
      titlesPending,
      reading: reading(index()),
    }
  }

  app.get('/api/feed', async (c) => {
    const did = requireDid(c)
    return c.json<FeedResponse>(await feedResponse(did, (db) => friendsFeed(db, did, c.req.query('cursor')), (db) => readingProgress(db, did)))
  })

  app.get('/api/feed/more', async (c) => {
    const viewer = requireDid(c)
    const [did, after] = [c.req.query('account'), c.req.query('after')]
    if (!did || !after) throw new ApiError(400, 'invalid_request', 'account and after are required')
    return c.json<FeedResponse>(await feedResponse(viewer, (db) => foldedLinks(db, viewer, { did, after }, c.req.query('cursor')), () => null))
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
      const read = (db: Db) => listLinks(db, { domain, followedBy: did, viewer: did, shares: true }, cursor)
      return c.json<FeedResponse>(await feedResponse(did, read, (db) => readingProgress(db, did)))
    }
    if (list !== 'everyone') throw new ApiError(400, 'invalid_request', 'list must be everyone or friends')
    const viewer = currentDid(c)
    return c.json<FeedResponse>(await feedResponse(viewer, (db) => listLinks(db, { domain, viewer: viewer ?? undefined, shares: false }, cursor), () => null))
  })

  app.get('/api/accounts/:account', async (c) => {
    const viewer = currentDid(c)
    const db = index()
    const account = findAccount(db, c.req.param('account'))
    if (!account || isHiddenAccount(db, account.did)) throw new ApiError(404, 'not_found', 'Strandline has nothing from that account')
    const { did, handle } = account
    const includesShares = viewer !== null && follows(db, viewer, did)
    const relation = did === viewer ? 'you' : includesShares ? 'followed' : 'other'
    const read = (latest: Db) => listLinks(latest, { by: did, viewer: viewer ?? undefined, shares: includesShares }, c.req.query('cursor'))
    return c.json<AccountResponse>({
      account: { did, handle, relation, avatarUrl: (await picturesOf([did]))(did) },
      includesShares,
      ...(await feedResponse(viewer, read, (latest) => (includesShares ? readingProgress(latest, viewer) : null))),
    })
  })

  app.get('/api/saves', async (c) => {
    const did = requireDid(c)
    const only = c.req.query('domain')
    const domain = only === undefined ? undefined : readDomain(only)
    const url = readUrl(c.req.query('url')) ?? undefined
    const { list, titlesPending } = await withTitles(
      (db) => listSaves(db, did, { cursor: c.req.query('cursor'), domain, url, tag: c.req.query('tag'), search: c.req.query('q') }),
      ({ untitled }) => untitled,
    )
    return c.json<SavesResponse>({ saves: list.saves, cursor: list.cursor, titlesPending })
  })

  app.get('/api/tags', (c) => {
    const did = requireDid(c)
    const url = readUrl(c.req.query('url'))
    return c.json<TagsResponse>({ tags: listTags(index(), did, url && new URL(url).hostname) })
  })

  app.post('/api/saves', async (c) => {
    const did = requireDid(c)
    const { browserTitle, ...input } = await readJson<NewSaveRequest>(
      c, { url: 'string', title: 'string', browserTitle: 'string', description: 'string', note: 'string', tags: 'strings' }, ['url'],
    )
    index()
    const repo = await openRepo(auth, did, allowlist)
    const spare = tidy(browserTitle, 300)
    if (spare && !input.title?.trim() && !(await pages.titleOf(index(), input.url.trim(), SAVE_TITLE_WAIT_MS))) input.title = spare
    const rkey = await createSave(repo, getDb, input)
    usage.count('save')
    return c.json({ rkey }, 201)
  })

  app.patch('/api/saves/:rkey', async (c) => {
    const did = requireDid(c)
    const input = await readJson<EditSaveRequest>(c, { title: 'string?', description: 'string?', note: 'string?', tags: 'strings' })
    index()
    await editSave(await openRepo(auth, did, allowlist), getDb, readKey(c), input)
    usage.count('edit')
    return c.body(null, 204)
  })

  app.delete('/api/saves/:rkey', async (c) => {
    const did = requireDid(c)
    index()
    await deleteSave(await openRepo(auth, did, allowlist), getDb, readKey(c))
    usage.count('remove')
    return c.body(null, 204)
  })

  if (IS_HOSTED) {
    app.get(METADATA_PATH, (c) => c.json(auth.published.metadata))
    app.get(JWKS_PATH, (c) => c.json(auth.published.jwks))
    // The app catches this address before it loads. It is only seen if the link was opened elsewhere.
    app.get(APP_RETURN_PATH, (c) => {
      c.header('cache-control', 'no-store')
      return c.text('Go back to the Strandline app to finish signing in.')
    })
  }
  if (IOS_APP_ID) {
    // Apple reads this to check that the app may catch sign-ins here.
    app.get('/.well-known/apple-app-site-association', (c) => c.json({ webcredentials: { apps: [IOS_APP_ID] } }))
  }

  app.all('/api/*', () => {
    throw new ApiError(404, 'not_found', 'No such route')
  })
  for (const [route, counted] of Object.entries(PAGE_ROUTES)) {
    app.get(
      route,
      async (c, next) => {
        if (isPageView(c.req.raw.headers)) usage.count(counted)
        const page = route === '/' ? await pageWithPopular(c) : null
        if (page === null) return next()
        revalidate('', c)
        return c.html(page)
      },
      serveStatic({ path: './dist/index.html', onFound: revalidate }),
    )
  }
  // Their names change with their contents.
  app.use('/assets/*', serveStatic({ root: './dist', onFound: (_, c) => c.header('cache-control', 'public, max-age=31536000, immutable') }))
  app.use(serveStatic({ root: './dist', onFound: revalidate }))

  app.onError((err, c) => {
    const { status, code, message } = toApiError(err, () => {
      const token = tokenOf(c)
      return token !== undefined && auth.didFor(token) === null
    })
    if (!(err instanceof ApiError) && status >= 500) console.error(`${c.req.method} ${c.req.path} failed:`, err)
    return c.json<ErrorResponse>({ error: code, message }, status)
  })
  return app
}

/** The token the iOS app sends, or undefined for a browser. */
function bearerToken(c: Context): string | undefined {
  return /^Bearer (.+)$/i.exec(c.req.header('authorization') ?? '')?.[1]
}

/** What says who is asking. A request that brings a token goes by that alone, whatever cookies come with it. */
function tokenOf(c: Context): string | undefined {
  return bearerToken(c) ?? getCookie(c, SESSION_COOKIE)
}

/** Adds data to a page, for its script to read. Other people wrote some of it, so nothing in it may end the element. */
function putInPage(html: string, id: string, data: unknown): string {
  const json = JSON.stringify(data).replaceAll('<', '\\u003c')
  // A function, because text to insert can have a special meaning, as `$&` does.
  return html.replace('</body>', () => `<script type="application/json" id="${id}">${json}</script></body>`)
}

/** The page names the current assets, so an old copy would ask for ones that are gone. */
function revalidate(_path: string, c: Context): void {
  c.header('cache-control', 'no-cache')
}

function toApiError(err: unknown, sessionEnded: () => boolean): ApiError {
  if (err instanceof ApiError) return err
  if (err instanceof WriteNotAllowedError) {
    return new ApiError(403, 'writes_not_allowed', 'Strandline can’t save to this account yet.')
  }
  if (err instanceof InvalidSaveError) return new ApiError(400, 'invalid_request', err.message)
  if (err instanceof SaveNotFoundError) return new ApiError(404, 'not_found', err.message)
  // The OAuth client drops a session the account's server no longer accepts.
  if (sessionEnded()) return new ApiError(401, 'signed_out', 'Your sign-in has ended. Sign in again.')
  if (err instanceof XrpcError) {
    return new ApiError(502, 'upstream_failed', 'Your account’s server didn’t accept that. Try again in a moment.')
  }
  return new ApiError(500, 'internal', 'Something went wrong in Strandline. Try again in a moment.')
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

/** A path in this app, or the front page. Anything that could lead to another site is refused. */
function readPath(path: string | undefined): string {
  const url = path?.startsWith('/') ? URL.parse(path, ORIGIN) : null
  if (!url || url.origin !== ORIGIN || url.pathname.startsWith('//') || url.pathname.startsWith('/api/')) return '/'
  return url.pathname + url.search
}

/** A link in normalized form, or null if none was given. */
function readUrl(text: string | undefined): string | null {
  if (text === undefined) return null
  const url = normalizeUrl(text)
  if (!url) throw new ApiError(400, 'invalid_request', 'That is not a web address')
  return url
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
