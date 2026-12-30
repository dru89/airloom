// Hides things from everyone, or shows them again, beside a running server.
import { existsSync } from 'node:fs'
import { getAccount } from './accounts.ts'
import { openAuthDbBesideServer } from './auth-db.ts'
import { AUTH_DB, INDEX_DB } from './config.ts'
import { openIndexReadonly } from './db.ts'
import { parseDomain } from './domain.ts'
import { guardedFetch } from './guarded-fetch.ts'
import { type Hidden, HIDDEN_KINDS, type HiddenKind, HiddenList, linkMatcher } from './hidden.ts'
import { didOf } from './identity.ts'
import { normalizeUrl } from './normalize-url.ts'

const USAGE = `Usage: npm run hide                          Everything hidden, and why
       npm run hide account <handle> [why]   All of an account's saves and shares. A DID works too
       npm run hide domain <domain> [why]    Every link to a domain and its subdomains
       npm run hide link <url> [why]         One link
       npm run unhide account|domain|link <what>

The server notices within a minute. Accounts still see their own hidden saves.`

const [command, what, name, ...why] = process.argv.slice(2)

try {
  const db = openAuthDbBesideServer(AUTH_DB)
  const hidden = new HiddenList(db)
  if (command === 'hide' && what === undefined) list(hidden)
  else if ((command === 'hide' || command === 'unhide') && isKind(what) && name) {
    const target = { kind: what, value: await read(what, name) }
    if (command === 'hide') {
      hidden.add(target, why.join(' ') || null)
      console.log(`Hid ${describe(target)}. ${countOf(target)}`)
    } else {
      if (!hidden.remove(target)) throw new Error(`${describe(target)} wasn't hidden. See what is with: npm run hide`)
      console.log(`${describe(target)} will show again`)
    }
  } else console.log(USAGE)
  db.close()
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
}
await guardedFetch.close()

function isKind(text: string | undefined): text is HiddenKind {
  return HIDDEN_KINDS.some((each) => each === text)
}

async function read(kind: HiddenKind, text: string): Promise<string> {
  if (kind === 'account') return didOf(text)
  const value = kind === 'domain' ? parseDomain(text) : normalizeUrl(text)
  // Without a dot it would be a whole ending, such as every .com.
  if (!value || (kind === 'domain' && !value.includes('.'))) throw new Error(`${text} is not a ${kind === 'domain' ? 'domain, such as example.com' : 'link. It should start with https://'}`)
  return value
}

function describe({ kind, value }: Hidden): string {
  if (kind !== 'account') return kind === 'domain' ? `${value} and its subdomains` : value
  const handle = existsSync(INDEX_DB) && getAccount(openIndexReadonly(INDEX_DB), value)?.handle
  return handle ? `@${handle} (${value})` : value
}

/** How much it hides, so that a slip such as hiding a whole site is noticed. */
function countOf(target: Hidden): string {
  if (!existsSync(INDEX_DB)) return ''
  const db = openIndexReadonly(INDEX_DB)
  const isHidden = linkMatcher([target])
  const rows = db.prepare<[], { did: string; normalized_url: string }>('SELECT did, normalized_url FROM save JOIN link ON link.id = link_id').all()
  const count = rows.filter(({ did, normalized_url }) => (target.kind === 'account' ? did === target.value : isHidden(normalized_url))).length
  return `That is ${count} ${count === 1 ? 'save' : 'saves'} so far.`
}

function list(hidden: HiddenList): void {
  const entries = hidden.list()
  if (entries.length === 0) return console.log('Nothing is hidden')
  console.table(entries.map((entry) => ({ kind: entry.kind, what: describe(entry), hidden: entry.hidden_at.slice(0, 10), why: entry.reason ?? '' })))
}
