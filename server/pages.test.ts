import assert from 'node:assert/strict'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, type TestContext } from 'node:test'
import { gzipSync } from 'node:zlib'
import { PAGE_CONCURRENCY_PER_HOST, PAGE_MAX_BYTES } from './config.ts'
import { openIndex } from './db.ts'
import { BlockedAddressError, createGuardedFetch } from './guarded-fetch.ts'
import { fetchPage, PageFetcher, parsePage } from './pages.ts'

const fetch = createGuardedFetch({ isAllowed: (address) => address === '127.0.0.1' })
const HTML = { 'content-type': 'text/html; charset=utf-8' }

test('reads a page’s title and description', async (t) => {
  const url = await serve(t, (_req, res) =>
    res.writeHead(200, HTML).end('<title> Fish &amp;\n chips </title><meta name="description" content="Tasty">'))
  assert.deepEqual(await fetchPage(url, fetch), { title: 'Fish & chips', description: 'Tasty' })
})

test('parses titles', () => {
  const title = (html: string) => parsePage(html).title
  assert.equal(title('<title>Post | Site</title><meta property="og:title" content="Post">'), 'Post')
  assert.equal(title('<title>Post</title><meta property="og:title" content=" ">'), 'Post')
  assert.equal(title('<svg><title>Menu icon</title></svg><title>Post</title>'), 'Post')
  assert.equal(title('<title>First</title><title>Second</title>'), 'First')
  assert.equal(title('<title>&lt;b&gt;Bold&lt;/b&gt;</title>'), '<b>Bold</b>', 'kept as text')
  assert.equal(title('<title></title>'), null)
  assert.equal(title('<p>No title'), null)
  assert.equal(title(`<title>${'é'.repeat(400)}</title>`)!.length, 300)
})

test('stops reading at the size limit and uses what it has', async (t) => {
  let sent = 0
  let closed = () => {}
  const connectionClosed = new Promise<void>((resolve) => (closed = resolve))
  const url = await serve(t, (_req, res) => {
    res.writeHead(200, HTML).write('<title>Huge</title>')
    const chunk = 'x'.repeat(100_000)
    // Endless: only the reader hanging up stops it.
    const send = () => {
      while (!res.destroyed) {
        sent += chunk.length
        if (!res.write(chunk)) return void res.once('drain', send)
      }
    }
    res.once('close', closed)
    send()
  })
  assert.equal((await fetchPage(url, fetch)).title, 'Huge')
  await connectionClosed
  assert.ok(sent < PAGE_MAX_BYTES * 20, `the server got to send ${sent} bytes`)
})

test('counts the size after decompression', async (t) => {
  const url = await serve(t, (_req, res) =>
    res.writeHead(200, { ...HTML, 'content-encoding': 'gzip' }).end(gzipSync(' '.repeat(PAGE_MAX_BYTES) + '<title>Too late</title>')))
  assert.equal((await fetchPage(url, fetch)).title, null)
})

test('gives up at the time limit', async (t) => {
  const url = await serve(t, (_req, res) => void res.writeHead(200, HTML).write('<title>Slow</title>'))
  const startedAt = Date.now()
  await assert.rejects(fetchPage(url, fetch), { name: 'TimeoutError' })
  assert.ok(Date.now() - startedAt < 6_000)
})

for (const type of ['application/pdf', 'image/svg+xml', 'application/json', 'text/plain', undefined]) {
  test(`rejects ${type ?? 'a missing content type'}`, async (t) => {
    const url = await serve(t, (_req, res) => res.writeHead(200, type ? { 'content-type': type } : {}).end('<title>No</title>'))
    await assert.rejects(fetchPage(url, fetch), /sent/)
  })
}

test('rejects an error page, and a redirect to a private address', async (t) => {
  const missing = await serve(t, (_req, res) => res.writeHead(404, HTML).end('<title>Not found</title>'))
  await assert.rejects(fetchPage(missing, fetch), /404/)
  const inward = await serve(t, (_req, res) => res.writeHead(302, { location: 'http://192.168.1.1/' }).end())
  await assert.rejects(fetchPage(inward, fetch), BlockedAddressError)
})

test('decodes the charset from the header or the page', async (t) => {
  const latin1 = Buffer.from('<meta charset="iso-8859-1"><title>Café</title>', 'latin1')
  const url = await serve(t, (_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(latin1))
  assert.equal((await fetchPage(url, fetch)).title, 'Café')
})

test('leaves a failed page alone for a day, then tries again', async () => {
  const db = openIndex(':memory:')
  db.prepare("INSERT INTO link (id, normalized_url) VALUES (1, 'https://example.com')").run()
  let fetches = 0
  const pages = new PageFetcher(async () => {
    fetches++
    throw new Error('down')
  })
  const request = async () => {
    const pending = pages.request(db, [{ id: 1, url: 'https://example.com' }])
    await new Promise((resolve) => setTimeout(resolve, 5))
    return pending
  }
  assert.equal(await request(), true)
  assert.equal(await request(), false)
  assert.equal(fetches, 1)
  db.prepare("UPDATE link SET fetched_at = '2026-01-01T00:00:00.000Z'").run()
  assert.equal(await request(), true)
  assert.equal(fetches, 2)
})

test('drops a result when a rebuild has closed the index', async () => {
  const db = openIndex(':memory:')
  db.prepare("INSERT INTO link (id, normalized_url) VALUES (1, 'https://example.com')").run()
  const pages = new PageFetcher(async () => {
    db.close()
    throw new Error('down')
  })
  pages.request(db, [{ id: 1, url: 'https://example.com' }])
  await new Promise((resolve) => setTimeout(resolve, 5))
})

test('fetches from many sites at once, but only a few pages from each', async () => {
  const db = openIndex(':memory:')
  const insert = db.prepare('INSERT INTO link (id, normalized_url) VALUES (?, ?)')
  const links = Array.from({ length: 50 }, (_, id) => ({ id: id + 1, url: id < 40 ? `https://big.example/${id}` : `https://site${id}.example/` }))
  for (const { id, url } of links) insert.run(id, url)
  const running: string[] = []
  let [most, mostFromBig, fetches] = [0, 0, 0]
  const pages = new PageFetcher(async (url) => {
    fetches++
    running.push(new URL(url).host)
    most = Math.max(most, running.length)
    mostFromBig = Math.max(mostFromBig, running.filter((host) => host === 'big.example').length)
    await new Promise((resolve) => setTimeout(resolve, 2))
    running.splice(running.indexOf(new URL(url).host), 1)
    throw new Error('down')
  })
  pages.request(db, links)
  await pages.settled(links, 2_000)
  assert.equal(pages.request(db, links), false)
  assert.deepEqual([fetches, mostFromBig, most], [50, PAGE_CONCURRENCY_PER_HOST, PAGE_CONCURRENCY_PER_HOST + 10])
})

async function serve(t: TestContext, listener: RequestListener): Promise<string> {
  const server = createServer(listener)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
}

test('gives up on a title that takes too long', async () => {
  const db = openIndex(':memory:')
  const pages = new PageFetcher(() => new Promise(() => {}))
  const started = Date.now()
  assert.equal(await pages.titleOf(db, 'https://example.com/slow', 50), null)
  assert.ok(Date.now() - started < 1_000)
})
