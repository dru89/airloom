// The server as it runs in public, set up through the environment before anything is imported.
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { JoseKey } from '@atproto/jwk-jose'

const ALICE = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const PDS = 'https://pds.example'
const ORIGIN = 'https://strandline.example'
const key = await JoseKey.generate(['ES256'], 'test-key')
Object.assign(process.env, { PUBLIC_URL: ORIGIN, OAUTH_PRIVATE_KEY: JSON.stringify(key.privateJwk), ANYONE_CAN_SAVE: 'true', IOS_APP_ID: 'ABCDE12345.com.example.app' })

const { createApp } = await import('./api.ts')
const { BOT_LIMIT } = await import('./config.ts')
const { challengeFor, createAuth } = await import('./auth.ts')
const { openAuthDb } = await import('./auth-db.ts')
const { SAVES_STREAM, saveCursor } = await import('./cursor.ts')
const { openIndex } = await import('./db.ts')
const { PageFetcher } = await import('./pages.ts')
const { Usage } = await import('./usage.ts')
mock.method(console, 'warn', () => {})

/** Bodies sent to the account's server that prove who the client is. */
const signed: URLSearchParams[] = []
const network: typeof fetch = async (input, init) => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (url.host === 'plc.directory') {
    return Response.json({
      id: ALICE, alsoKnownAs: ['at://alice.example'],
      service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS }],
    })
  }
  switch (url.pathname) {
    case '/.well-known/oauth-protected-resource':
      return Response.json({ resource: PDS, authorization_servers: [PDS] })
    case '/.well-known/oauth-authorization-server':
      return Response.json({
        issuer: PDS, authorization_endpoint: `${PDS}/authorize`, token_endpoint: `${PDS}/token`,
        pushed_authorization_request_endpoint: `${PDS}/par`, require_pushed_authorization_requests: true,
        client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true,
        dpop_signing_alg_values_supported: ['ES256'], token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
        token_endpoint_auth_signing_alg_values_supported: ['ES256'], response_types_supported: ['code'], scopes_supported: ['atproto'],
      })
  }
  const form = new URLSearchParams(await request.text())
  signed.push(form)
  if (url.pathname === '/par') return Response.json({ request_uri: `urn:state:${form.get('state')}`, expires_in: 300 }, { status: 201 })
  assert.equal(url.pathname, '/token')
  return Response.json({
    access_token: 'access', refresh_token: 'refresh', token_type: 'DPoP', expires_in: 3_600, sub: ALICE,
    scope: 'atproto repo:community.lexicon.bookmarks.bookmark repo:com.kipclip.annotation',
  })
}

const db = openIndex(':memory:')
let served: typeof db | null = db
const authDb = openAuthDb(':memory:')
const auth = createAuth(authDb, { fetch: network, resolveHandle: async () => ALICE })
const app = createApp({ getDb: () => served, pages: new PageFetcher(), auth, usage: new Usage(authDb), lookUpAccount: async () => {} })

test('publishes who it is, and only the public half of its key', async () => {
  const metadata = await (await app.request(`${ORIGIN}/oauth-client-metadata.json`)).json()
  assert.equal(metadata.client_id, `${ORIGIN}/oauth-client-metadata.json`)
  assert.equal(metadata.policy_uri, `${ORIGIN}/privacy`)
  assert.deepEqual(metadata.redirect_uris, [`${ORIGIN}/api/oauth/callback`])
  assert.equal(metadata.token_endpoint_auth_method, 'private_key_jwt')

  const { keys } = await (await app.request(metadata.jwks_uri)).json()
  assert.deepEqual([keys.length, keys[0].kid, keys[0].x], [1, 'test-key', (key.privateJwk as { x?: string }).x])
  assert.ok(!('d' in keys[0]), 'the private half stays here')
})

test('signs in with its key, and keeps the cookie to HTTPS', async () => {
  const login = await app.request(`${ORIGIN}/api/login`, {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ account: 'alice.example' }),
  })
  assert.equal(login.status, 200)
  const cookiesOf = (response: Response) => response.headers.getSetCookie()
  const state = new URL((await login.json()).url).searchParams.get('request_uri')!.replace('urn:state:', '')
  const callback = await app.request(`${ORIGIN}/api/oauth/callback?${new URLSearchParams({ state, iss: PDS, code: 'code' })}`, {
    headers: { cookie: cookiesOf(login).map((cookie) => cookie.split(';')[0]).join('; ') },
  })
  assert.equal(callback.headers.get('location'), '/')
  for (const cookie of [...cookiesOf(login), ...cookiesOf(callback)]) assert.match(cookie, /; Secure/)
  assert.match(callback.headers.get('strict-transport-security')!, /max-age=\d+/)

  assert.equal(signed.length, 2)
  for (const form of signed) {
    assert.equal(form.get('client_id'), `${ORIGIN}/oauth-client-metadata.json`)
    const { payload } = await key.verifyJwt(form.get('client_assertion') as `${string}.${string}.${string}`)
    assert.equal(payload.aud, PDS)
  }
  const session = cookiesOf(callback).find((cookie) => cookie.startsWith('strandline_session'))!.split(';')[0]!
  const { account } = await (await app.request(`${ORIGIN}/api/me`, { headers: { cookie: session } })).json()
  assert.deepEqual([account.did, account.canWrite], [ALICE, true])
})

test('a sign-in from the app ends at an address that only the app it names can catch', async () => {
  const site = await app.request(`${ORIGIN}/.well-known/apple-app-site-association`)
  assert.match(site.headers.get('content-type')!, /^application\/json/)
  assert.deepEqual(await site.json(), { webcredentials: { apps: ['ABCDE12345.com.example.app'] } })

  const login = await app.request(`${ORIGIN}/api/app/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: 'alice.example', challenge: challengeFor('secret') }),
  })
  const state = new URL((await login.json()).url).searchParams.get('request_uri')!.replace('urn:state:', '')
  const callback = await app.request(`${ORIGIN}/api/oauth/callback?${new URLSearchParams({ state, iss: PDS, code: 'code' })}`)
  const end = new URL(callback.headers.get('location')!)
  assert.equal(end.origin + end.pathname, `${ORIGIN}/app/signed-in`)
  assert.ok(end.searchParams.get('code'))
  const opened = await app.request(end.href)
  assert.deepEqual([opened.status, opened.headers.get('cache-control'), opened.headers.get('referrer-policy')], [200, 'no-store', 'no-referrer'])
})

test('sends other host names to the public one', async () => {
  const response = await app.request('https://www.strandline.example/domain/github.com?list=friends')
  assert.equal(response.headers.get('location'), `${ORIGIN}/domain/github.com?list=friends`)
})

test('the health check fails once the stream has stopped, whatever name it is asked by', async () => {
  const check = async () => {
    const response = await app.request('http://10.0.0.1:3000/api/health')
    return [response.status, (await response.json()).status]
  }
  saveCursor(db, SAVES_STREAM, 1)
  assert.deepEqual(await check(), [200, 'ok'])
  saveCursor(db, SAVES_STREAM, 1, new Date(Date.now() - 16 * 60_000).toISOString())
  assert.deepEqual(await check(), [503, 'stream_stopped'])
  served = null
  assert.deepEqual(await check(), [200, 'rebuilding'])
  served = db
})

test('bots that give their name share one limit on the API, but not on pages or the health check', async () => {
  const ask = (path: string, agent: string) => app.request(ORIGIN + path, { headers: { 'user-agent': agent } })
  const crawler = 'Mozilla/5.0 (compatible; ExaSearchBot/1.0; +https://crawler.exa.ai/)'
  for (let i = 0; i < BOT_LIMIT.max; i++) assert.equal((await ask('/api/popular', i % 2 ? crawler : 'OtherBot/1.0')).status, 200)
  const refused = await ask('/api/popular', crawler)
  assert.equal(refused.status, 429)
  assert.match(refused.headers.get('retry-after')!, /^\d+$/)
  assert.equal((await refused.json()).error, 'too_many_requests')
  assert.equal((await ask('/api/popular', 'Mozilla/5.0 (iPhone; CPU iPhone OS 20_0 like Mac OS X) Safari/605.1.15')).status, 200)
  assert.equal((await ask('/api/popular', 'Mozilla/5.0 (Linux; Android 15; CUBOT KINGKONG) Chrome/150.0 Mobile')).status, 200)
  assert.notEqual((await ask('/domain/example.com', crawler)).status, 403)
  saveCursor(db, SAVES_STREAM, 1)
  assert.equal((await ask('/api/health', 'Mozilla/5.0+(compatible; UptimeRobot/2.0)')).status, 200)
})
