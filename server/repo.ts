import { Client, XrpcResponseError } from '@atproto/lex'
import type { Auth } from './auth.ts'
import { WRITE_LIST } from './config.ts'
import type { WriteList } from './settings.ts'

export class WriteNotAllowedError extends Error {}

/**
 * Opens an account's repo for writing. Every write goes through here, because records are real
 * and public even when Strandline runs on localhost.
 */
export async function openRepo(auth: Auth, did: string, allowlist: WriteList = WRITE_LIST): Promise<Client> {
  if (!allowlist.has(did)) throw new WriteNotAllowedError(`${did} may not be written to`)
  return new Client(await auth.oauthSession(did))
}

/** A record as it is now in the repo, or null if there is none. */
export async function readRecord(
  repo: Client,
  collection: `${string}.${string}.${string}`,
  rkey: string,
): Promise<{ cid: string | undefined; value: Record<string, unknown> } | null> {
  try {
    const { body } = await repo.getRecord(collection, rkey)
    return { cid: body.cid, value: body.value }
  } catch (err) {
    if (err instanceof XrpcResponseError && err.error === 'RecordNotFound') return null
    throw err
  }
}
