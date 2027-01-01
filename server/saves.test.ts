// Signs in and writes saves against a made-up account server: a PDS that is also its own OAuth
// server. Nothing here reaches the network.
import assert from 'node:assert/strict'
import { beforeEach, mock, test } from 'node:test'
import type { AccountResponse, DomainResponse, EditSaveRequest, FeedResponse, NewSaveRequest, SavesResponse } from '../shared/api.ts'
import { ensureAccount, setAccountStatus } from './accounts.ts'
import { createApp } from './api.ts'
import { challengeFor, createAuth } from './auth.ts'
import { openAuthDb } from './auth-db.ts'
import { ORIGIN, SIGN_IN_LIMIT, SIGNED_OUT_LIMIT } from './config.ts'
import { type Db, openIndex } from './db.ts'
import { PageFetcher } from './pages.ts'
import { ANNOTATION, BOOKMARK, CARD, putRecord } from './records.ts'
import { putPost } from './shares.ts'
import { parseAllowlist } from './settings.ts'
import { PAGES, Usage } from './usage.ts'

const ALICE = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const BOB = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'
const PDS = 'https://pds.example'
const HANDLES: Record<string, string> = { 'alice.example': ALICE, 'bob.example': BOB }

type RecordValue = Record<string, unknown>
/** Every record on the server, by at:// URI. */
let records: Map<string, RecordValue>
let writes: string[]
let rejectTokens: boolean
let signingIn: string
/** What the account's server grants. Null grants whatever was asked for. */
let grants: string | null
let asked: string
let db: Db | null
let authDb: ReturnType<typeof openAuthDb>
let app: ReturnType<typeof createApp>
let auth: ReturnType<typeof createAuth>
let address: string | undefined
/** What every page answers with. Null turns the server away. */
let pageHtml: string | null
let pagesRead: number
/** The signed-in accounts, each time the app says they changed. */
let viewers: string[][]

mock.method(console, 'warn', () => {})
mock.method(console, 'error', () => {})

beforeEach(() => {
  records = new Map()
  writes = []
  rejectTokens = false
  grants = null
  db = openIndex(':memory:')
  authDb = openAuthDb(':memory:')
  address = undefined
  auth = createAuth(authDb, { fetch: network, resolveHandle: async (handle) => HANDLES[handle] ?? null })
  pageHtml = null
  pagesRead = 0
  const pages = new PageFetcher(async (url) => {
    pagesRead++
    const bytes = Buffer.from(pageHtml ?? '<title>Just a moment...</title>')
    return { url, status: pageHtml === null ? 403 : 200, headers: new Headers({ 'content-type': 'text/html' }), body: bytes.toString(), bytes }
  })
  viewers = []
  const onViewersChanged = () => viewers.push(auth.signedInDids())
  app = createApp({ getDb: () => db, pages, auth, usage: new Usage(authDb), onViewersChanged, addressOf: () => address, allowlist: new Set([ALICE]), lookUpAccount: async () => {} })
})

const network: typeof fetch = async (input, init) => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (url.host === 'plc.directory') {
    const did = decodeURIComponent(url.pathname.slice(1))
    return Response.json({
      id: did,
      alsoKnownAs: [`at://${Object.keys(HANDLES).find((handle) => HANDLES[handle] === did)}`],
      service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS }],
    })
  }
  assert.equal(url.origin, PDS, `unexpected request to ${url}`)
  switch (url.pathname) {
    case '/.well-known/oauth-protected-resource':
      return Response.json({ resource: PDS, authorization_servers: [PDS] })
    case '/.well-known/oauth-authorization-server':
      return Response.json({
        issuer: PDS,
        authorization_endpoint: `${PDS}/authorize`,
        token_endpoint: `${PDS}/token`,
        revocation_endpoint: `${PDS}/revoke`,
        pushed_authorization_request_endpoint: `${PDS}/par`,
        require_pushed_authorization_requests: true,
        client_id_metadata_document_supported: true,
        authorization_response_iss_parameter_supported: true,
        dpop_signing_alg_values_supported: ['ES256'],
        token_endpoint_auth_methods_supported: ['none'],
        response_types_supported: ['code'],
        scopes_supported: ['atproto'],
      })
    case '/par': {
      const form = new URLSearchParams(await request.text())
      signingIn = HANDLES[form.get('login_hint')!]!
      asked = form.get('scope')!
      return Response.json({ request_uri: `urn:state:${form.get('state')}`, expires_in: 300 }, { status: 201 })
    }
    case '/token':
      return Response.json({
        access_token: 'access', refresh_token: 'refresh', token_type: 'DPoP', expires_in: 3_600, scope: grants ?? asked, sub: signingIn,
      })
    case '/revoke':
      return Response.json({})
  }
  if (rejectTokens) {
    return Response.json({ error: 'InvalidToken' }, { status: 401, headers: { 'www-authenticate': 'DPoP error="invalid_token"' } })
  }
  return xrpc(url, request)
}

async function xrpc(url: URL, request: Request): Promise<Response> {
  assert.equal(request.headers.get('authorization'), 'DPoP access')
  assert.ok(request.headers.get('dpop'))
  const uriOf = ({ repo, collection, rkey }: Record<string, unknown>) => `at://${String(repo)}/${String(collection)}/${String(rkey)}`
  const cid = 'bafyreidfayvfuwqa7qlnopdjiqrxzs6blmoeu4rujcjtnci5beludirz2a'
  const commit = { cid, rev: '3l2222222222a' }
  const method = url.pathname.replace('/xrpc/', '')
  if (method === 'com.atproto.repo.getRecord') {
    const uri = uriOf(Object.fromEntries(url.searchParams))
    const value = records.get(uri)
    if (!value) return Response.json({ error: 'RecordNotFound', message: 'No such record' }, { status: 400 })
    return Response.json({ uri, cid, value })
  }
  const body = await request.json()
  switch (method) {
    case 'com.atproto.repo.applyWrites': {
      writes.push(body.writes.map((write: RecordValue) => String(write.$type).split('#')[1]).join('+'))
      const results = body.writes.map((write: RecordValue) => {
        const uri = uriOf({ ...write, repo: body.repo })
        if (String(write.$type).endsWith('#delete')) {
          assert.ok(records.delete(uri), `deleted ${uri}, which does not exist`)
          return { $type: 'com.atproto.repo.applyWrites#deleteResult' }
        }
        records.set(uri, write.value as RecordValue)
        return { $type: 'com.atproto.repo.applyWrites#createResult', uri, cid }
      })
      return Response.json({ commit, results })
    }
    case 'com.atproto.repo.createRecord':
    case 'com.atproto.repo.putRecord':
      writes.push(method.split('.').at(-1)!)
      records.set(uriOf(body), body.record)
      return Response.json({ uri: uriOf(body), cid, commit })
  }
  throw new Error(`Unexpected call to ${method}`)
}

/** A browser with its own cookies. */
function browser() {
  const cookies = new Map<string, string>()
  async function send(method: string, path: string, body?: unknown, origin = ORIGIN) {
    const response = await app.request(new URL(path, ORIGIN).href, {
      method,
      headers: {
        cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
        ...(method !== 'GET' && { origin }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    for (const cookie of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!
      assert.match(cookie, /HttpOnly/)
      assert.match(cookie, /SameSite=Lax/)
      if (/Max-Age=0/.test(cookie)) cookies.delete(name!)
      else cookies.set(name!, value!)
    }
    return response
  }
  return {
    send,
    cookies,
    /** The link the account's server sends the browser back to. */
    async startSignIn(account: string, returnTo?: string) {
      const { url } = await (await send('POST', '/api/login', { account, returnTo })).json()
      const state = new URL(url).searchParams.get('request_uri')!.replace('urn:state:', '')
      return `/api/oauth/callback?${new URLSearchParams({ state, iss: PDS, code: 'code' }).toString()}`
    },
    async signIn(account = 'alice.example') {
      const response = await send('GET', await this.startSignIn(account))
      assert.equal(response.headers.get('location'), '/')
      return this
    },
    save: (input: NewSaveRequest) => send('POST', '/api/saves', input),
    edit: (rkey: string, input: EditSaveRequest) => send('PATCH', `/api/saves/${rkey}`, input),
    remove: (rkey: string) => send('DELETE', `/api/saves/${rkey}`),
    saves: async () => ((await (await send('GET', '/api/saves')).json()) as SavesResponse).saves,
    me: async () => (await (await send('GET', '/api/me')).json()).account,
  }
}

/** The iOS app: it has no cookies, names no origin, and sends its token with every request. */
function phone(secret = 'a secret the app made') {
  let token: string | undefined
  async function send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await app.request(new URL(path, ORIGIN).href, {
      method,
      headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body !== undefined && { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    assert.deepEqual(response.headers.getSetCookie(), [], 'the app gets no cookies')
    return response
  }
  return {
    send,
    token: () => token,
    async startSignIn(account = 'alice.example') {
      const { url } = await (await send('POST', '/api/app/login', { account, challenge: challengeFor(secret) })).json()
      const state = new URL(url).searchParams.get('request_uri')!.replace('urn:state:', '')
      return `/api/oauth/callback?${new URLSearchParams({ state, iss: PDS, code: 'code' }).toString()}`
    },
    collect: (code: string, withSecret = secret) => send('POST', '/api/app/session', { code, secret: withSecret }),
    async signIn(account?: string) {
      const response = await this.collect(codeIn(await browser().send('GET', await this.startSignIn(account))))
      assert.equal(response.status, 200)
      token = (await response.json()).token
      return this
    },
    me: async () => (await (await send('GET', '/api/me')).json()).account,
  }
}

/** What the browser brings back to the app. */
function returned(response: Response): URLSearchParams {
  const url = new URL(response.headers.get('location')!)
  assert.equal(url.href.split('?')[0], 'strandline://signed-in')
  return url.searchParams
}
const codeIn = (response: Response) => returned(response).get('code')!

const bookmarkUri = (rkey: string) => `at://${ALICE}/${BOOKMARK}/${rkey}`
const annotationUri = (rkey: string) => `at://${ALICE}/${ANNOTATION}/${rkey}`

test('signs in, and signs out for good', async () => {
  const alice = browser()
  assert.equal(await alice.me(), null)
  assert.equal((await alice.send('GET', '/api/saves')).status, 401)
  await alice.signIn('@Alice.example')
  assert.deepEqual(await alice.me(), { did: ALICE, handle: null, canWrite: true, avatarUrl: null })

  const token = alice.cookies.get('strandline_session')!
  assert.ok(!JSON.stringify(authDb.prepare('SELECT * FROM browser_session').all()).includes(token), 'the token is stored hashed')
  assert.equal((await alice.send('POST', '/api/logout')).status, 204)
  alice.cookies.set('strandline_session', token)
  assert.equal(await alice.me(), null)
  assert.equal(authDb.prepare('SELECT count(*) FROM oauth_session').pluck().get(), 0)
})

test('the friends feed needs a sign-in, and the circle hears about every one', async () => {
  const alice = browser()
  assert.equal((await alice.send('GET', '/api/feed')).status, 401)
  await alice.signIn()
  const feed = await alice.send('GET', '/api/feed')
  assert.equal(feed.status, 200)
  assert.deepEqual(await feed.json(), { links: [], cursor: null, titlesPending: false, reading: { done: 0, total: 0 } })
  await alice.send('POST', '/api/logout')
  assert.deepEqual(viewers, [[ALICE], []])
})

test('signing out of one browser leaves another signed in', async () => {
  const [one, two] = [await browser().signIn(), await browser().signIn()]
  await one.send('POST', '/api/logout')
  assert.equal(await one.me(), null)
  assert.equal((await two.save({ url: 'https://example.com/a' })).status, 201)
})

test('forgets a sign-in once it runs out in every browser', async () => {
  const [one] = [await browser().signIn(), await browser().signIn(), await browser().signIn('bob.example')]
  const expire = (limit: number) => authDb.prepare('UPDATE browser_session SET expires_at = ? WHERE token_hash IN (SELECT token_hash FROM browser_session WHERE did = ? AND expires_at > ? LIMIT ?)')
    .run('2026-01-01T00:00:00.000Z', ALICE, '2026-01-01T00:00:00.000Z', limit)
  expire(1)
  assert.equal(auth.endExpired(), false, 'still signed in elsewhere')
  assert.deepEqual(auth.signedInDids().toSorted(), [ALICE, BOB])
  expire(1)
  assert.deepEqual(auth.signedInDids(), [BOB])
  assert.equal(auth.endExpired(), true)
  assert.deepEqual(authDb.prepare('SELECT did FROM oauth_session').pluck().all(), [BOB])
  assert.equal(await one.me(), null)
})

test('limits requests from one address, and sign-ins sooner', async () => {
  const alice = browser()
  address = '203.0.113.1'
  const start = () => alice.send('POST', '/api/login', { account: 'nobody.example' })
  for (let i = 0; i < SIGN_IN_LIMIT.max; i++) assert.equal((await start()).status, 400)
  const refused = await start()
  assert.equal(refused.status, 429)
  assert.ok(Number(refused.headers.get('retry-after')) > 0)
  assert.equal((await refused.json()).error, 'too_many_requests')
  assert.equal((await alice.send('GET', '/api/me')).status, 200)

  for (let i = SIGN_IN_LIMIT.max + 2; i < SIGNED_OUT_LIMIT.max; i++) await alice.send('GET', '/api/me')
  assert.equal((await alice.send('GET', '/api/me')).status, 429)
  address = '203.0.113.2'
  assert.equal((await alice.send('GET', '/api/me')).status, 200)
  address = '203.0.113.3'
  await alice.signIn()
  for (let i = 0; i < SIGNED_OUT_LIMIT.max; i++) await alice.send('GET', '/api/me')
  assert.equal((await alice.send('GET', '/api/me')).status, 200, 'someone signed in has more')
})

test('someone who has to wait is told until when, and their tokens are dropped', async () => {
  auth.members.setPaused(true)
  const alice = browser()
  const landsOn = async (returnTo: string) => (await alice.send('GET', await alice.startSignIn('alice.example', returnTo))).headers.get('location')
  assert.equal(await landsOn('/?link=x'), '/?link=x&sign-in=waiting')
  assert.equal(await alice.me(), null)
  assert.equal(authDb.prepare('SELECT count(*) FROM oauth_session').pluck().get(), 0)
  assert.deepEqual(auth.members.counts(), { joined: 0, joinedToday: 0, waiting: 1 })

  auth.members.setPaused(false)
  await alice.signIn()
  auth.members.remove(ALICE)
  assert.equal(await alice.me(), null)
  assert.equal(auth.endExpired(), true)
  assert.equal(await landsOn('/friends'), '/friends?sign-in=waiting')
})

test('refuses a sign-in that another browser started', async () => {
  const link = await browser().startSignIn('bob.example')
  const victim = browser()
  assert.equal((await victim.send('GET', link)).headers.get('location'), '/?sign-in=failed')
  await victim.startSignIn('alice.example')
  assert.equal((await victim.send('GET', link)).headers.get('location'), '/?sign-in=failed')
  assert.equal(await victim.me(), null)
})

test('the app signs in through a browser, saves with its token, and signs out for good', async () => {
  const alice = await phone().signIn('@Alice.example')
  assert.equal((await alice.me()).did, ALICE)
  assert.deepEqual(viewers, [[ALICE]])
  const stored = JSON.stringify([authDb.prepare('SELECT * FROM browser_session').all(), authDb.prepare('SELECT * FROM app_sign_in').all()])
  assert.ok(!stored.includes(alice.token()!), 'the token is stored hashed')

  assert.equal((await alice.send('POST', '/api/saves', { url: 'https://example.com/a' })).status, 201)
  assert.equal((await alice.send('POST', '/api/logout')).status, 204)
  assert.equal(await alice.me(), null)
  assert.equal((await alice.send('GET', '/api/saves')).status, 401)
  assert.equal(authDb.prepare('SELECT count(*) FROM oauth_session').pluck().get(), 0)
})

test('the app can collect a sign-in once, soon, and only with its own secret', async () => {
  const alice = phone()
  const newCode = async () => codeIn(await browser().send('GET', await alice.startSignIn()))
  const refused = async (code: string, secret?: string) => {
    const response = await alice.collect(code, secret)
    assert.deepEqual([response.status, (await response.json()).error], [400, 'sign_in_expired'])
  }
  const used = await newCode()
  assert.equal((await alice.collect(used)).status, 200)
  await refused(used)

  const guessed = await newCode()
  await refused(guessed, 'another secret')
  await refused(guessed) // a wrong secret spends it

  const late = await newCode()
  authDb.prepare('UPDATE app_sign_in SET expires_at = ?').run('2026-01-01T00:00:00.000Z')
  await refused(late)

  const removed = await newCode()
  auth.members.remove(ALICE)
  await refused(removed)
  for (const challenge of ['', 'short', `${challengeFor('x')}=`]) {
    assert.equal((await alice.send('POST', '/api/app/login', { account: 'alice.example', challenge })).status, 400)
  }
})

test('a link from someone else’s app signs nobody in', async () => {
  const mallory = phone('mallory’s secret')
  const victim = browser()
  await victim.startSignIn('alice.example')
  const code = codeIn(await victim.send('GET', await mallory.startSignIn('bob.example')))
  assert.equal(await victim.me(), null, 'the browser it was opened in')
  assert.equal((await phone().collect(code)).status, 400, 'the app on that phone')
  assert.equal(authDb.prepare('SELECT count(*) FROM browser_session').pluck().get(), 0)

  // Nor does a browser take an app's sign-in for its own, whatever its cookie says.
  const forged = browser()
  forged.cookies.set('strandline_sign_in', `app:${challengeFor('mallory’s secret')}`)
  assert.ok(codeIn(await forged.send('GET', await mallory.startSignIn('bob.example'))))
  assert.equal(await forged.me(), null)
})

test('the app hears why a sign-in didn’t work', async () => {
  const alice = phone()
  const link = (await alice.startSignIn()).replace('code=code', 'error=access_denied')
  assert.equal(returned(await browser().send('GET', link)).toString(), 'sign-in=cancelled')
  grants = 'atproto'
  assert.equal(returned(await browser().send('GET', await alice.startSignIn())).toString(), 'sign-in=failed')
  grants = null
  auth.members.setPaused(true)
  assert.equal(returned(await browser().send('GET', await alice.startSignIn())).toString(), 'sign-in=waiting')
  assert.equal((await alice.send('POST', '/api/app/login', { account: 'nobody.example', challenge: challengeFor('x') })).status, 400)
})

test('a sign-in the app has still to collect outlives the clean-up, and signing out elsewhere', async () => {
  const [web, alice] = [await browser().signIn(), phone()]
  const code = codeIn(await browser().send('GET', await alice.startSignIn()))
  await web.send('POST', '/api/logout')
  assert.equal(auth.endExpired(), false)
  assert.equal((await alice.collect(code)).status, 200)

  await browser().send('GET', await alice.startSignIn('bob.example'))
  authDb.prepare('UPDATE app_sign_in SET expires_at = ?').run('2026-01-01T00:00:00.000Z')
  assert.equal(auth.endExpired(), true, 'one never collected is forgotten')
  assert.deepEqual(authDb.prepare('SELECT did FROM oauth_session').pluck().all(), [ALICE])
})

test('a token stands alone: cookies add nothing to it, and another site can’t use either', async () => {
  const [web, alice] = [await browser().signIn('bob.example'), await phone().signIn()]
  const cookie = `strandline_session=${web.cookies.get('strandline_session')}`
  const me = async (authorization: string) => (await (await app.request(`${ORIGIN}/api/me`, { headers: { cookie, authorization } })).json()).account?.did
  assert.equal(await me(`Bearer ${alice.token()}`), ALICE)
  assert.equal(await me('Bearer nonsense'), undefined, 'a bad token doesn’t fall back to the cookie')
  const save = { url: 'https://example.com/' }
  assert.equal((await alice.send('POST', '/api/saves', save, { origin: 'https://evil.example' })).status, 403)
  assert.equal((await alice.send('POST', '/api/app/session', { code: 'x', secret: 'x' }, { origin: 'https://evil.example' })).status, 403)
  const withoutOrigin = await app.request(`${ORIGIN}/api/saves`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(save) })
  assert.equal(withoutOrigin.status, 403, 'a cookie still needs an origin')
  assert.deepEqual(writes, [])
})

test('comes back to the page the sign-in started from, and never to another site', async () => {
  const landsOn = async (returnTo: string) => {
    const alice = browser()
    return (await alice.send('GET', await alice.startSignIn('alice.example', returnTo))).headers.get('location')
  }
  assert.equal(await landsOn('/friends'), '/friends')
  assert.equal(await landsOn('/?link=https%3A%2F%2Fexample.com%2F'), '/?link=https%3A%2F%2Fexample.com%2F')
  for (const elsewhere of ['https://evil.example/', '//evil.example/', '/\\evil.example/', '/.//evil.example/', '/api/logout', 'friends']) {
    assert.equal(await landsOn(elsewhere), '/', elsewhere)
  }
  const alice = browser()
  await alice.startSignIn('alice.example', '/?link=x')
  assert.equal((await alice.send('GET', '/api/oauth/callback')).headers.get('location'), '/?link=x&sign-in=failed')
})

test('says when a handle leads nowhere, and lets a sign-in be cancelled', async () => {
  const alice = browser()
  const unknown = await alice.send('POST', '/api/login', { account: 'nobody.example' })
  assert.equal(unknown.status, 400)
  assert.equal((await unknown.json()).error, 'unknown_handle')
  const link = (await alice.startSignIn('alice.example')).replace('code=code', 'error=access_denied')
  assert.equal((await alice.send('GET', link)).headers.get('location'), '/')
  assert.equal(await alice.me(), null)
})

test('refuses changes that come from another site', async () => {
  const alice = await browser().signIn()
  for (const origin of ['https://evil.example', 'http://localhost:3000', 'null', '']) {
    const response = await alice.send('POST', '/api/saves', { url: 'https://example.com/' }, origin)
    assert.equal(response.status, 403, origin)
  }
  assert.deepEqual(writes, [])
})

test('refuses to write to an account off the allowlist', async () => {
  const uri = `at://${BOB}/${BOOKMARK}/3kaaaaaaaaaaa`
  records.set(uri, { $type: BOOKMARK, subject: 'https://example.com/', createdAt: '2026-12-01T00:00:00Z' })
  const bob = await browser().signIn('bob.example')
  assert.equal((await bob.me()).canWrite, false)
  for (const response of [
    await bob.save({ url: 'https://example.com/new' }),
    await bob.edit('3kaaaaaaaaaaa', { title: 'New' }),
    await bob.remove('3kaaaaaaaaaaa'),
  ]) {
    assert.equal(response.status, 403)
    assert.equal((await response.json()).error, 'writes_not_allowed')
  }
  assert.deepEqual(writes, [])
  assert.equal(records.size, 1)
})

test('the allowlist starts empty and takes only DIDs', () => {
  assert.equal(parseAllowlist('').size, 0)
  assert.deepEqual([...parseAllowlist(` ${ALICE}, ${BOB} `)], [ALICE, BOB])
  assert.throws(() => parseAllowlist('alice.example'), /takes DIDs/)
})

test('saves a link with an annotation under the same key, in one write', async () => {
  const alice = await browser().signIn()
  const response = await alice.save({ url: ' https://example.com/a?utm_source=x ', title: 'My title', tags: ['news', ' news', ''] })
  assert.equal(response.status, 201)
  const { rkey } = await response.json()

  assert.deepEqual(writes, ['create+create'])
  const { createdAt, ...bookmark } = records.get(bookmarkUri(rkey))!
  assert.ok(createdAt)
  assert.deepEqual(bookmark, { $type: BOOKMARK, subject: 'https://example.com/a?utm_source=x', tags: ['news'] })
  assert.deepEqual(records.get(annotationUri(rkey)), { $type: ANNOTATION, subject: bookmarkUri(rkey), title: 'My title', createdAt })

  const [save] = await alice.saves()
  assert.equal(save!.saverTitle, 'My title')
  assert.equal(save!.rkey, rkey)
})

test('uses the browser’s title only when the page’s can’t be read', async () => {
  const alice = await browser().signIn()
  const savedAs = async (input: NewSaveRequest) => {
    const response = await alice.save(input)
    assert.equal(response.status, 201)
    return records.get(annotationUri((await response.json()).rkey))?.title
  }
  assert.equal(await savedAs({ url: 'https://example.com/blocked', browserTitle: ' From\n Safari ' }), 'From Safari')
  const [save] = await alice.saves()
  assert.deepEqual([save!.saverTitle, save!.pageTitle], ['From Safari', null])
  assert.equal(await savedAs({ url: 'https://example.com/blocked', browserTitle: 'Again' }), 'Again')
  assert.equal(pagesRead, 1, 'a page that failed is left alone')
  assert.equal(await savedAs({ url: 'https://example.com/long', browserTitle: 'x'.repeat(2_000) }), `${'x'.repeat(299)}…`, 'never stops a save')
  assert.equal(await savedAs({ url: 'https://example.com/typed', title: 'Typed', browserTitle: 'From Safari' }), 'Typed')
  assert.equal(await savedAs({ url: 'https://example.com/empty', browserTitle: '  ' }), undefined)

  pageHtml = '<p>No title'
  assert.equal(await savedAs({ url: 'https://example.com/untitled', browserTitle: 'From Safari' }), 'From Safari')
  pageHtml = '<title>Its own</title>'
  assert.equal(await savedAs({ url: 'https://example.com/open', browserTitle: 'From Safari' }), undefined)
  assert.equal((await alice.saves())[0]!.pageTitle, 'Its own')
})

test('writes no annotation when nothing was typed', async () => {
  const alice = await browser().signIn()
  const { rkey } = await (await alice.save({ url: 'https://example.com/a', title: '  ' })).json()
  assert.deepEqual(writes, ['create'])
  await alice.edit(rkey, { title: '' })
  assert.deepEqual(writes, ['create'])
  await alice.edit(rkey, { description: 'Worth reading' })
  assert.equal(records.get(annotationUri(rkey))!.description, 'Worth reading')
  assert.equal((await alice.saves())[0]!.saverDescription, 'Worth reading')
})

test('refuses links it can’t save', async () => {
  const alice = await browser().signIn()
  for (const input of [{ url: 'javascript:alert(1)' }, { url: 'example.com' }, {}, { url: 'https://example.com/', title: 'x'.repeat(1_001) }]) {
    assert.equal((await alice.save(input as NewSaveRequest)).status, 400, JSON.stringify(input).slice(0, 50))
  }
  assert.deepEqual(writes, [])
})

test('a link can be saved again, and each save stands alone', async () => {
  const alice = await browser().signIn()
  const { rkey } = await (await alice.save({ url: 'https://example.com/a', title: 'First' })).json()
  assert.equal((await alice.save({ url: 'https://example.com/a?utm_source=x', title: 'Second' })).status, 201)
  assert.deepEqual((await alice.saves()).map((save) => save.saverTitle), ['Second', 'First'])
  await alice.remove(rkey)
  assert.deepEqual((await alice.saves()).map((save) => save.saverTitle), ['Second'])
})

test('an edit keeps what other apps wrote', async () => {
  const alice = await browser().signIn()
  const { rkey } = await (await alice.save({ url: 'https://example.com/a', title: 'Old', description: 'Keep' })).json()
  const annotation = { ...records.get(annotationUri(rkey))!, note: 'From kipclip', favicon: 'https://example.com/i.png', extra: 1 }
  records.set(annotationUri(rkey), annotation) // the index has not heard about this

  assert.equal((await alice.edit(rkey, { title: 'New' })).status, 204)
  assert.deepEqual(records.get(annotationUri(rkey)), { ...annotation, title: 'New' })
  assert.equal((await alice.saves())[0]!.saverTitle, 'New')

  await alice.edit(rkey, { title: null })
  const { title: _title, ...untitled } = annotation as RecordValue
  assert.deepEqual(records.get(annotationUri(rkey)), untitled)
})

test('an edit reads the annotation from the repo, or else one under another key', async () => {
  const alice = await browser().signIn()
  const createdAt = '2026-12-01T00:00:00Z'
  const { rkey } = await (await alice.save({ url: 'https://example.com/a' })).json()
  records.set(annotationUri(rkey), { $type: ANNOTATION, subject: bookmarkUri(rkey), note: 'Not indexed yet', createdAt })
  await alice.edit(rkey, { title: 'New' })
  assert.equal(records.get(annotationUri(rkey))!.note, 'Not indexed yet')

  const { rkey: second } = await (await alice.save({ url: 'https://example.com/b' })).json()
  const other = { did: ALICE, collection: ANNOTATION, rkey: '3kzzzzzzzzzzz' } as const
  const value = { $type: ANNOTATION, subject: bookmarkUri(second), note: 'Other key', createdAt }
  records.set(annotationUri(other.rkey), value)
  putRecord(db!, other, value)
  await alice.edit(second, { title: 'New' })
  assert.deepEqual(records.get(annotationUri(second)), { ...value, title: 'New' })
})

test('deleting a save deletes every annotation of it', async () => {
  const alice = await browser().signIn()
  const { rkey } = await (await alice.save({ url: 'https://example.com/a', title: 'Mine' })).json()
  const other = { did: ALICE, collection: ANNOTATION, rkey: '3kzzzzzzzzzzz' } as const
  const value = { $type: ANNOTATION, subject: bookmarkUri(rkey), title: 'Other key', createdAt: '2026-12-01T00:00:00Z' }
  records.set(annotationUri(other.rkey), value)
  putRecord(db!, other, value)

  assert.equal((await alice.remove(rkey)).status, 204)
  assert.equal(records.size, 0)
  assert.deepEqual(await alice.saves(), [])
  assert.equal(db!.prepare('SELECT count(*) FROM annotation').pluck().get(), 0)
  assert.equal((await alice.remove(rkey)).status, 204, 'deleting twice is fine')
})

test('lists only the viewer’s saves, a page at a time', async () => {
  const alice = await browser().signIn()
  for (let i = 0; i < 55; i++) {
    // Pairs share a time, so the cursor has to tell them apart.
    const createdAt = new Date(Date.UTC(2026, 11, 1, 0, Math.floor(i / 2))).toISOString()
    putRecord(db!, { did: ALICE, collection: CARD, rkey: `k${i}` }, { type: 'URL', content: { url: `https://example.com/${i}` }, createdAt })
    putRecord(db!, { did: BOB, collection: BOOKMARK, rkey: `k${i}` }, { subject: `https://example.com/${i}`, createdAt })
  }
  const first: SavesResponse = await (await alice.send('GET', '/api/saves')).json()
  const second: SavesResponse = await (await alice.send('GET', `/api/saves?cursor=${encodeURIComponent(first.cursor!)}`)).json()
  assert.deepEqual([first.saves.length, second.saves.length, second.cursor], [50, 5, null])
  assert.equal(new Set([...first.saves, ...second.saves].map((save) => save.rkey)).size, 55)
  assert.ok([...first.saves, ...second.saves].every((save) => save.source === 'semble'))
})

/** Alice follows Bob, who saved one link from example.com and posted another. */
function bobsLinks() {
  putRecord(db!, { did: BOB, collection: BOOKMARK, rkey: 's1' }, { subject: 'https://example.com/saved', createdAt: '2026-01-01T00:00:00Z' })
  putRecord(db!, { did: BOB, collection: ANNOTATION, rkey: 's1' }, { subject: `at://${BOB}/${BOOKMARK}/s1`, title: 'Relabelled', createdAt: '2026-01-01T00:00:00Z' })
  putPost(db!, BOB, 'p1', { createdAt: new Date().toISOString(), embed: { external: { uri: 'https://example.com/posted' } } })
  ensureAccount(db!, ALICE)
  db!.prepare('INSERT INTO follow VALUES (?, ?, ?)').run('at://follow', ALICE, BOB)
  db!.prepare('UPDATE account SET handle = ? WHERE did = ?').run('bob.example', BOB)
}

test('a domain opens on the list asked for, or one that has something', async () => {
  bobsLinks()
  const alice = await browser().signIn()
  const domain = async (query = '', who = alice) => (await (await who.send('GET', `/api/domains/www.Example.com${query}`)).json()) as DomainResponse
  const before = await domain('?list=you')
  assert.equal(before.domain, 'example.com')
  assert.deepEqual(before.lists, [{ list: 'everyone', count: 1 }, { list: 'friends', count: 2 }, { list: 'you', count: 0 }])
  assert.equal(before.open, 'everyone')
  assert.equal((await domain('?list=friends')).open, 'friends')
  assert.equal((await domain()).open, 'everyone')

  await alice.save({ url: 'https://example.com/mine' })
  await alice.save({ url: 'https://elsewhere.net/' })
  assert.equal((await domain('?list=you')).open, 'you')
  const { saves } = (await (await alice.send('GET', '/api/saves?domain=example.com')).json()) as SavesResponse
  assert.deepEqual(saves.map(({ url }) => url), ['https://example.com/mine'])

  const visitor = await domain('?list=friends', browser())
  assert.deepEqual([visitor.lists, visitor.open], [[{ list: 'everyone', count: 2 }], 'everyone'])
})

test('opens on friends when only they have links from a domain', async () => {
  bobsLinks()
  putPost(db!, BOB, 'p2', { createdAt: new Date().toISOString(), embed: { external: { uri: 'https://posted.net/' } } })
  const alice = await browser().signIn()
  assert.equal((await (await alice.send('GET', '/api/domains/posted.net')).json()).open, 'friends')
})

test('anyone can list a domain, but friends’ links need a sign-in', async () => {
  bobsLinks()
  const urls = async (who: ReturnType<typeof browser>, list: string) =>
    ((await (await who.send('GET', `/api/domains/example.com/links?list=${list}`)).json()) as FeedResponse).links.map(({ url }) => url)
  const visitor = browser()
  assert.deepEqual(await urls(visitor, 'everyone'), ['https://example.com/saved'])
  assert.equal((await visitor.send('GET', '/api/domains/example.com/links?list=friends')).status, 401)
  assert.equal((await visitor.send('GET', '/api/domains/example.com/links?list=you')).status, 400)
  assert.equal((await visitor.send('GET', '/api/domains/not%20a%20domain')).status, 400)
  assert.deepEqual(await urls(await visitor.signIn(), 'friends'), ['https://example.com/posted', 'https://example.com/saved'])
})

test('an account’s posts show only to those who follow it, and its titles to nobody', async () => {
  bobsLinks()
  const visitor = browser()
  const get = async (account: string) => (await (await visitor.send('GET', `/api/accounts/${account}`)).json()) as AccountResponse
  const seen = await get('Bob.example')
  assert.deepEqual(seen.account, { did: BOB, handle: 'bob.example', avatarUrl: null, relation: 'other' })
  assert.deepEqual([seen.includesShares, seen.links.length], [false, 1])
  assert.ok(!JSON.stringify(seen).includes('Relabelled'))
  await visitor.signIn()
  const followed = await get(encodeURIComponent(BOB))
  assert.deepEqual([followed.includesShares, followed.links.length], [true, 2])
  assert.deepEqual([followed.account.relation, followed.links[0]!.activity[0]!.relation], ['followed', 'followed'])
  assert.equal((await get(encodeURIComponent(ALICE))).account.relation, 'you')
  setAccountStatus(db!, BOB, 'deactivated')
  assert.equal((await visitor.send('GET', '/api/accounts/bob.example')).status, 404)
  assert.equal((await visitor.send('GET', '/api/accounts/nobody.example')).status, 404)
})

test('asks for a new sign-in once the account’s server ends the session', async () => {
  const alice = await browser().signIn()
  rejectTokens = true
  const response = await alice.save({ url: 'https://example.com/a' })
  assert.equal(response.status, 401)
  assert.equal((await response.json()).error, 'signed_out')
  assert.equal(await alice.me(), null)
})

test('a write still succeeds if a rebuild begins before it finishes', async () => {
  const alice = await browser().signIn()
  const saving = alice.save({ url: 'https://example.com/a' })
  setImmediate(() => (db = null))
  assert.equal((await saving).status, 201)
  assert.equal((await alice.save({ url: 'https://example.com/b' })).status, 503)
})

test('a note goes in the annotation, and an edit to it leaves the rest alone', async () => {
  const alice = await browser().signIn()
  const { rkey } = await (await alice.save({ url: 'https://example.com/noted', note: ' For the diagrams ' })).json()
  assert.equal(records.get(annotationUri(rkey))!.note, 'For the diagrams')
  assert.equal('note' in records.get(bookmarkUri(rkey))!, false)
  assert.equal((await alice.saves())[0]!.saverNote, 'For the diagrams')

  records.get(annotationUri(rkey))!.description = 'Copied by kipclip'
  assert.equal((await alice.edit(rkey, { note: 'For the maps' })).status, 204)
  assert.deepEqual([records.get(annotationUri(rkey))!.note, records.get(annotationUri(rkey))!.description], ['For the maps', 'Copied by kipclip'])
  assert.equal((await alice.edit(rkey, { note: null })).status, 204)
  assert.equal((await alice.saves())[0]!.saverNote, null)
})

test('an edit replaces the tags on the bookmark and leaves the rest of it alone', async () => {
  const alice = await browser().signIn()
  const { rkey } = await (await alice.save({ url: 'https://example.com/a', tags: ['old', 'kept'] })).json()
  const bookmark = { ...records.get(bookmarkUri(rkey))!, $enriched: { from: 'kipclip' } }
  records.set(bookmarkUri(rkey), bookmark)
  writes = []

  assert.equal((await alice.edit(rkey, { tags: ['kept', ' new ', 'new', ''] })).status, 204)
  assert.deepEqual(records.get(bookmarkUri(rkey)), { ...bookmark, tags: ['kept', 'new'] })
  assert.deepEqual((await alice.saves())[0]!.tags, ['kept', 'new'])
  await alice.edit(rkey, { tags: ['kept', 'new'] })
  await alice.edit(rkey, { note: 'Only a note' })
  assert.deepEqual(writes, ['putRecord', 'createRecord'], 'tags that did not change are not written')

  await alice.edit(rkey, { tags: [] })
  assert.equal('tags' in records.get(bookmarkUri(rkey))!, false)
  assert.equal((await alice.saves())[0]!.saverNote, 'Only a note')
})

test('finds the viewer’s saves of one link, however its address was written', async () => {
  const alice = await browser().signIn()
  await alice.save({ url: 'https://example.com/a?utm_source=x', tags: ['b'] })
  await alice.save({ url: 'https://example.com/b', tags: ['b', 'a'] })
  const find = async (url: string) => alice.send('GET', `/api/saves?${new URLSearchParams({ url }).toString()}`)
  assert.deepEqual(((await (await find('http://www.example.com/a/')).json()) as SavesResponse).saves.map(({ url }) => url), ['https://example.com/a?utm_source=x'])
  assert.deepEqual((await (await find('https://example.com/none')).json()).saves, [])
  assert.equal((await find('nonsense')).status, 400)
  assert.deepEqual(await (await alice.send('GET', '/api/tags')).json(), { tags: [{ name: 'b', count: 2 }, { name: 'a', count: 1 }] })
  await alice.save({ url: 'https://other.example/1', tags: ['c'] })
  const near = await (await alice.send('GET', '/api/tags?url=https%3A%2F%2Fwww.other.example%2F2')).json()
  assert.deepEqual(near.tags.map(({ name }: { name: string }) => name), ['c', 'b', 'a'], 'tags used on the same domain come first')
  assert.equal((await browser().send('GET', '/api/tags')).status, 401)
})

test('a sign-in that can’t update saves does not count', async () => {
  const alice = await browser().signIn()
  const old = `atproto repo:${BOOKMARK}?action=create&action=delete repo:${ANNOTATION}`
  authDb.prepare("UPDATE oauth_session SET value = json_set(value, '$.tokenSet.scope', ?)").run(old)
  assert.equal(await alice.me(), null)
  assert.equal(await (await alice.signIn()).me().then((me) => me.did), ALICE)

  grants = old
  const refused = browser()
  const response = await refused.send('GET', await refused.startSignIn('alice.example'))
  assert.match(response.headers.get('location')!, /sign-in=failed/)
  assert.equal(await refused.me(), null)
})

test('your saves can be searched, and narrowed to a tag', async () => {
  const alice = await browser().signIn()
  await alice.save({ url: 'https://example.com/looms', title: 'Weaving basics', tags: ['Craft', 'to read'] })
  await alice.save({ url: 'https://example.com/100%25', note: 'All about WEAVING wool', tags: ['craft'] })
  await alice.save({ url: 'https://other.example/x_y', title: 'Something else' })
  const find = async (query: Record<string, string>) => {
    const { saves } = (await (await alice.send('GET', `/api/saves?${new URLSearchParams(query)}`)).json()) as SavesResponse
    return saves.map(({ url }) => new URL(url).pathname).toSorted()
  }
  assert.deepEqual(await find({ q: 'weaving' }), ['/100%25', '/looms'], 'in a title or a note')
  assert.deepEqual(await find({ q: ' wool  weaving ' }), ['/100%25'], 'every word, in any order')
  assert.deepEqual(await find({ q: 'other.example' }), ['/x_y'], 'in the address')
  assert.deepEqual(await find({ q: 'x_y' }), ['/x_y'])
  assert.deepEqual(await find({ q: 'o_m' }), [], 'wildcards mean themselves')
  assert.deepEqual(await find({ tag: 'to read' }), ['/looms'])
  assert.deepEqual(await find({ tag: 'craft', q: 'weaving' }), ['/100%25'])
  assert.equal((await find({ q: ' ' })).length, 3)
})

test('counts what people do, once it has worked, and keeps nothing about who', async () => {
  const alice = await browser().signIn()
  const { rkey } = await (await alice.save({ url: 'https://example.com/a', tags: ['secret'] })).json()
  await alice.edit(rkey, { title: 'New' })
  await alice.remove(rkey)
  assert.equal((await alice.save({ url: 'nonsense' })).status, 400)
  await browser().signIn()

  const none = Object.fromEntries(PAGES.map((page) => [`view:${page}`, 0]))
  assert.deepEqual(new Usage(authDb).sinceStart(), { ...none, sign_in: 2, new_account: 1, save: 1, edit: 1, remove: 1 })
  const rows = authDb.prepare('SELECT * FROM daily_total').all() as { day: string }[]
  assert.equal(rows.length, 5)
  for (const row of rows) {
    assert.deepEqual(Object.keys(row), ['day', 'what', 'total'])
    assert.match(row.day, /^\d{4}-\d{2}-\d{2}$/)
  }
})

test('counts pages people open by kind, and not those that bots and browsers read by themselves', async () => {
  const open = (path: string, headers: Record<string, string> = {}) =>
    app.request(ORIGIN + path, { headers: { 'sec-fetch-dest': 'document', 'user-agent': 'Mozilla/5.0 Firefox/150.0', ...headers } })
  for (const path of ['/', '/?sign-in=failed', '/saves', '/friends', '/domain/example.com', `/account/${ALICE}`, '/privacy']) await open(path)
  await open('/', { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1) Chrome/150.0' })
  await open('/', { 'sec-purpose': 'prefetch' })
  await open('/', { 'sec-fetch-dest': 'empty' })
  await app.request(`${ORIGIN}/`) // as Fly's own check does
  await open('/api/me')
  await open('/nowhere')

  const { sign_in, ...totals } = new Usage(authDb).sinceStart()
  assert.equal(sign_in, 0)
  assert.deepEqual(
    PAGES.map((page) => [page, totals[`view:${page}`]]),
    [['popular', 2], ['saves', 1], ['friends', 1], ['domain', 1], ['account', 1], ['privacy', 1]],
  )
})
