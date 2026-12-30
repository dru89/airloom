import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import { isIP, type LookupFunction } from 'node:net'
import ipaddr from 'ipaddr.js'
import { Agent, fetch, type RequestInit } from 'undici'
import { USER_AGENT } from './config.ts'

const MAX_REDIRECTS = 3
const TIMEOUT_MS = 5_000
/** Longer, because giving up on a write leaves us unsure whether it happened. */
const CREDENTIALED_TIMEOUT_MS = 30_000
const DEFAULT_MAX_BYTES = 10_000_000

export class BlockedAddressError extends Error {}

export class HttpError extends Error {
  status: number
  /** The XRPC error name, when the body has one. */
  code: string | undefined
  /** How long a rate-limited host asked us to wait. */
  retryAfterMs: number | undefined
  constructor(url: string, { status, body, headers }: Pick<GuardedResponse, 'status' | 'body' | 'headers'>) {
    const { error, message } = parseXrpcError(body)
    super(`${status}${error ? ` ${error}` : ''} from ${new URL(url).host}${message ? `: ${message}` : ''}`)
    this.status = status
    this.code = error
    const seconds = Number(headers.get('retry-after') ?? NaN)
    this.retryAfterMs = Number.isNaN(seconds) ? undefined : seconds * 1_000
  }
}

export interface GuardedResponse {
  url: string
  status: number
  headers: Headers
  body: string
  bytes: Buffer
}

export interface GuardedFetchOptions {
  maxBytes?: number
  /** Past maxBytes, stop reading and return what arrived instead of failing. */
  truncate?: boolean
  /** Fail before reading the body unless its content type is one of these. */
  contentTypes?: string[]
}

type ResolveAll = (host: string, callback: (err: Error | null, addresses: LookupAddress[]) => void) => void

/** True only for ordinary public unicast addresses. */
export function isPublicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false
  // process() unwraps IPv4-mapped IPv6, so ::ffff:127.0.0.1 is judged as 127.0.0.1.
  return ipaddr.process(address).range() === 'unicast'
}

interface GuardOptions {
  resolveAll?: ResolveAll
  isAllowed?: (address: string) => boolean
}

/** Sends one request, without following redirects, and only to a public address. */
function createGuardedRequest({
  resolveAll = (host, callback) => dnsLookup(host, { all: true }, callback),
  isAllowed = isPublicAddress,
}: GuardOptions) {
  // The socket connects to the addresses returned here, so the address checked is the address used.
  const lookup: LookupFunction = (host, options, callback) => {
    resolveAll(host, (err, addresses) => {
      if (err) return callback(err, [])
      const blocked = addresses.find(({ address }) => !isAllowed(address))
      if (blocked) return callback(new BlockedAddressError(`${host} resolves to ${blocked.address}`), [])
      const first = addresses[0]
      if (!first) return callback(new Error(`${host} has no addresses`), [])
      if (options.all) callback(null, addresses)
      else callback(null, first.address, first.family)
    })
  }
  const dispatcher = new Agent({ connect: { lookup, timeout: TIMEOUT_MS } })

  async function request(url: URL, init: RequestInit) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new BlockedAddressError(`${url.protocol} is not allowed`)
    }
    // Sockets skip the lookup when the host is already an address, so check those here.
    const host = url.hostname.replace(/^\[|\]$/g, '')
    if (isIP(host) && !isAllowed(host)) throw new BlockedAddressError(`${host} is not allowed`)

    return fetch(url, { ...init, dispatcher, redirect: 'manual' }).catch((err: unknown) => {
      // fetch hides the reason behind "fetch failed".
      throw err instanceof Error && err.cause instanceof Error ? err.cause : err
    })
  }
  return Object.assign(request, { close: () => dispatcher.destroy() })
}

async function readBody(url: URL, body: AsyncIterable<Uint8Array> | null, maxBytes: number, truncate = false): Promise<Buffer> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of body ?? []) {
    size += chunk.byteLength
    if (size > maxBytes && !truncate) throw new Error(`Response from ${url.host} is over ${maxBytes} bytes`)
    chunks.push(chunk)
    if (size > maxBytes) break // leaving the loop closes the connection
  }
  return Buffer.concat(chunks).subarray(0, maxBytes)
}

/**
 * Builds a fetch that is safe to point at hosts learned from the network. The arguments
 * exist for tests; everything else uses `guardedFetch`.
 */
export function createGuardedFetch(options: GuardOptions = {}) {
  const request = createGuardedRequest(options)

  async function guardedFetch(
    input: string,
    { maxBytes = DEFAULT_MAX_BYTES, truncate = false, contentTypes }: GuardedFetchOptions = {},
  ): Promise<GuardedResponse> {
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    let url = new URL(input)

    for (let redirects = 0; ; redirects++) {
      const response = await request(url, {
        signal,
        headers: { 'user-agent': USER_AGENT, ...(contentTypes && { accept: contentTypes.join(', ') }) },
      })

      const location = response.headers.get('location')
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel()
        if (redirects === MAX_REDIRECTS) throw new Error(`More than ${MAX_REDIRECTS} redirects from ${input}`)
        url = new URL(location, url)
        continue
      }

      const contentType = response.headers.get('content-type')?.split(';', 1)[0]!.trim().toLowerCase()
      if (contentTypes && !contentTypes.includes(contentType ?? '')) {
        await response.body?.cancel()
        throw new Error(`${url.host} sent ${contentType ?? 'no content type'}`)
      }

      const bytes = await readBody(url, response.body, maxBytes, truncate)
      return {
        url: url.href,
        status: response.status,
        headers: new Headers([...response.headers]),
        body: bytes.toString('utf8'),
        bytes,
      }
    }
  }
  /**
   * Ends every request and connection. Undici goes on connecting to a host that doesn't answer,
   * once for each request that timed out, which would keep the process from exiting.
   */
  return Object.assign(guardedFetch, { close: request.close })
}

export const guardedFetch = createGuardedFetch()
export type GuardedFetch = (input: string, options?: GuardedFetchOptions) => Promise<GuardedResponse>

/**
 * The same guard with the standard fetch signature, for libraries that send their own requests.
 * Never follows a redirect, since these requests can carry credentials.
 */
export function createStandardGuardedFetch(options: GuardOptions = {}): typeof globalThis.fetch {
  const send = createGuardedRequest(options)
  return async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const response = await send(url, {
      method: request.method,
      headers: [...request.headers],
      body: request.body ? new Uint8Array(await request.arrayBuffer()) : null,
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(CREDENTIALED_TIMEOUT_MS)]),
    })
    if (response.status >= 300 && response.status < 400 && request.redirect !== 'manual') {
      await response.body?.cancel()
      throw new Error(`${url.host} answered with a redirect`)
    }
    const bytes = await readBody(url, response.body, DEFAULT_MAX_BYTES)
    const hasBody = ![204, 205, 304].includes(response.status)
    return new Response(hasBody ? new Uint8Array(bytes) : null, { status: response.status, headers: [...response.headers] })
  }
}

export const standardGuardedFetch = createStandardGuardedFetch()

/** How much more several responses may add up to. */
export interface ByteBudget {
  bytesLeft: number
}

/** Callers must check the shape: the body is whatever the host chose to send. */
export async function fetchJson(url: string, budget?: ByteBudget): Promise<unknown> {
  const response = await guardedFetch(url, budget && { maxBytes: Math.min(budget.bytesLeft, DEFAULT_MAX_BYTES) })
  if (budget) budget.bytesLeft -= response.bytes.byteLength
  if (response.status !== 200) throw new HttpError(url, response)
  return JSON.parse(response.body)
}

function parseXrpcError(body: string): { error?: string; message?: string } {
  try {
    const { error, message } = JSON.parse(body)
    return {
      error: typeof error === 'string' ? error.slice(0, 100) : undefined,
      message: typeof message === 'string' ? message.slice(0, 200) : undefined,
    }
  } catch {
    return {}
  }
}
