import { Resolver } from 'node:dns/promises'
import { isDidString, isHandleString } from '@atproto/lex'
import { PLC_URL } from './config.ts'
import { fetchJson, guardedFetch, HttpError } from './guarded-fetch.ts'

export interface Identity {
  pdsUrl: string
  /** Null when the claimed handle does not resolve back to the DID. */
  handle: string | null
}

const dns = new Resolver({ timeout: 3_000, tries: 1 })

export async function resolveIdentity(did: string): Promise<Identity> {
  const { pdsUrl, claimedHandle } = parseDidDocument(did, await fetchJson(didDocumentUrl(did)))
  const verified = claimedHandle !== null && (await resolveHandle(claimedHandle)) === did
  return { pdsUrl, handle: verified ? claimedHandle : null }
}

export function didDocumentUrl(did: string): string {
  if (did.startsWith('did:plc:')) return `${PLC_URL}/${did}`
  // atproto allows only a bare host in did:web, with no path.
  const host = /^did:web:([a-zA-Z0-9.-]+)$/.exec(did)?.[1]
  if (host) return `https://${host}/.well-known/did.json`
  throw new Error(`Unsupported DID: ${did}`)
}

/**
 * Whether a failed lookup means the identity was permanently deleted. The relay goes on listing
 * such accounts. The PLC directory also answers 404 for a DID it has never had, with another message.
 */
export function isDeletedIdentity(err: unknown): boolean {
  return err instanceof HttpError && err.status === 404 && err.message.includes('DID not available')
}

export function parseDidDocument(did: string, doc: any): { pdsUrl: string; claimedHandle: string | null } {
  if (doc?.id !== did) throw new Error(`DID document for ${did} has the wrong id`)

  const services: any[] = Array.isArray(doc.service) ? doc.service : []
  const endpoint = services.find(
    (s) => typeof s?.id === 'string' && s.id.endsWith('#atproto_pds') && s.type === 'AtprotoPersonalDataServer',
  )?.serviceEndpoint
  const pds = typeof endpoint === 'string' ? URL.parse(endpoint) : null
  if (!pds) throw new Error(`DID document for ${did} has no PDS`)

  const aliases: unknown[] = Array.isArray(doc.alsoKnownAs) ? doc.alsoKnownAs : []
  const alias = aliases.find((a): a is string => typeof a === 'string' && a.startsWith('at://'))
  const handle = alias?.slice('at://'.length).toLowerCase()
  return { pdsUrl: pds.origin, claimedHandle: handle && isHandleString(handle) ? handle : null }
}

/** The DID a handle points at, by DNS and then by HTTPS, or null if neither answers. */
export async function resolveHandle(handle: string): Promise<string | null> {
  try {
    const records = (await dns.resolveTxt(`_atproto.${handle}`)).map((parts) => parts.join(''))
    const dids = records.filter((record) => record.startsWith('did='))
    if (dids.length > 0) return dids.length === 1 ? dids[0]!.slice('did='.length) : null
  } catch {
    // Most handles have no DNS record.
  }
  try {
    const { status, body } = await guardedFetch(`https://${handle}/.well-known/atproto-did`, { maxBytes: 10_000 })
    return status === 200 ? body.trim() : null
  } catch {
    return null
  }
}

/** The DID of an account someone typed, as a handle or a DID. */
export async function didOf(name: string): Promise<string> {
  const did = isDidString(name) ? name : await resolveHandle(name.replace(/^@/, '').toLowerCase())
  if (!did || !isDidString(did)) throw new Error(`No account found for ${name}`)
  return did
}
