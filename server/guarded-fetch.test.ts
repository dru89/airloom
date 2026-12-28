import assert from 'node:assert/strict'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, type TestContext } from 'node:test'
import {
  BlockedAddressError, createGuardedFetch, createStandardGuardedFetch, guardedFetch, isPublicAddress, standardGuardedFetch,
} from './guarded-fetch.ts'

const blocked = [
  '127.0.0.1', '127.8.8.8', '0.0.0.0', '10.0.0.1', '172.16.0.1', '192.168.1.1',
  '169.254.169.254', '100.64.0.1', '224.0.0.1', '255.255.255.255',
  '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::7f00:1',
]
for (const address of blocked) {
  test(`isPublicAddress rejects ${address}`, () => assert.equal(isPublicAddress(address), false))
}
for (const address of ['1.1.1.1', '2606:4700:4700::1111']) {
  test(`isPublicAddress accepts ${address}`, () => assert.equal(isPublicAddress(address), true))
}

for (const url of [
  'http://127.0.0.1:8080/', 'http://[::1]:8080/', 'http://localhost:8080/',
  'http://2130706433:8080/', 'http://0x7f.1:8080/', 'file:///etc/passwd',
]) {
  test(`guardedFetch rejects ${url}`, () => assert.rejects(guardedFetch(url), BlockedAddressError))
}

test('rejects a name that resolves to a private address', async () => {
  const fetch = createGuardedFetch({ resolveAll: resolveTo('192.168.1.1') })
  await assert.rejects(fetch('http://innocent.example/'), BlockedAddressError)
})

test('rejects a name when any of its addresses is private', async () => {
  const fetch = createGuardedFetch({ resolveAll: resolveTo('1.1.1.1', '10.0.0.1') })
  await assert.rejects(fetch('http://mixed.example/'), BlockedAddressError)
})

// The remaining tests need a server, which can only be on loopback, so they allow exactly
// 127.0.0.1 and leave every other address to the real check.
const allowTestServer = (address: string) => address === '127.0.0.1' || isPublicAddress(address)

for (const target of ['http://127.0.0.2/', 'http://169.254.169.254/latest', 'http://[::1]/', 'http://private.example/']) {
  test(`rejects a redirect to ${target}`, async (t) => {
    const origin = await serve(t, (_req, res) => res.writeHead(302, { location: target }).end())
    const fetch = createGuardedFetch({ isAllowed: allowTestServer, resolveAll: resolveTo('10.0.0.1') })
    await assert.rejects(fetch(origin), BlockedAddressError)
  })
}

test('follows three redirects and refuses a fourth', async (t) => {
  const origin = await serve(t, (req, res) => {
    const left = Number(req.url!.slice(1))
    if (left > 0) res.writeHead(302, { location: `/${left - 1}` }).end()
    else res.end('done')
  })
  const fetch = createGuardedFetch({ isAllowed: allowTestServer })
  assert.equal((await fetch(`${origin}/3`)).body, 'done')
  await assert.rejects(fetch(`${origin}/4`), /More than 3 redirects/)
})

test('stops reading past the size limit', async (t) => {
  const origin = await serve(t, (_req, res) => res.end('x'.repeat(5_000)))
  const fetch = createGuardedFetch({ isAllowed: allowTestServer })
  await assert.rejects(fetch(origin, { maxBytes: 1_000 }), /over 1000 bytes/)
})

test('gives up after five seconds, even mid-body', async (t) => {
  const origin = await serve(t, (_req, res) => void res.write('partial'))
  const fetch = createGuardedFetch({ isAllowed: allowTestServer })
  await assert.rejects(fetch(origin), { name: 'TimeoutError' })
})

function resolveTo(...addresses: string[]) {
  return (_host: string, callback: (err: null, found: { address: string; family: number }[]) => void) =>
    callback(null, addresses.map((address) => ({ address, family: 4 })))
}

test('closing ends requests that are waiting', async (t) => {
  const origin = await serve(t, () => {})
  const fetch = createGuardedFetch({ isAllowed: () => true })
  const waiting = assert.rejects(fetch(origin))
  const startedAt = Date.now()
  await new Promise((resolve) => setTimeout(resolve, 50))
  await fetch.close()
  await waiting
  assert.ok(Date.now() - startedAt < 1_000)
})

async function serve(t: TestContext, listener: RequestListener): Promise<string> {
  const server = createServer(listener)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

test('the standard fetch checks addresses, sends the whole request and refuses redirects', async (t) => {
  await assert.rejects(standardGuardedFetch('http://127.0.0.1:8080/'), BlockedAddressError)
  const viaDns = createStandardGuardedFetch({ resolveAll: resolveTo('10.0.0.1') })
  await assert.rejects(viaDns('https://pds.example/xrpc/x', { method: 'POST', body: '{}' }), BlockedAddressError)

  const origin = await serve(t, (req, res) => {
    if (req.url === '/moved') return void res.writeHead(307, { location: 'http://10.0.0.1/' }).end()
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => res.writeHead(201, { 'x-seen': `${req.method} ${req.headers.authorization}` }).end(body))
  })
  const fetch = createStandardGuardedFetch({ isAllowed: allowTestServer })
  const response = await fetch(`${origin}/`, { method: 'POST', body: 'hello', headers: { authorization: 'DPoP x' } })
  assert.equal(response.status, 201)
  assert.equal(response.headers.get('x-seen'), 'POST DPoP x')
  assert.equal(await response.text(), 'hello')
  await assert.rejects(fetch(`${origin}/moved`, { headers: { authorization: 'DPoP x' } }), /answered with a redirect/)
})
