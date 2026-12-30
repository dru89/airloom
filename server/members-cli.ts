// Shows and changes who may use Strandline, beside a running server. It leaves sign-ins alone except
// to end those of an account being removed, so it can't upset a token the server is refreshing.
import { existsSync } from 'node:fs'
import { getAccount } from './accounts.ts'
import { openAuthDbBesideServer } from './auth-db.ts'
import { AUTH_DB, INDEX_DB } from './config.ts'
import { openIndexReadonly } from './db.ts'
import { guardedFetch } from './guarded-fetch.ts'
import { didOf, resolveIdentity } from './identity.ts'
import { isIn, Members } from './members.ts'

const USAGE = `Usage: npm run members [command]

  list               Everyone who has joined or is waiting, and when (the default)
  let-in <account>   Lets an account in now, or before it asks. Takes a handle or DID
  remove <account>   Signs an account out and keeps it out
  forget <account>   Signs an account out and deletes what is kept about it. It can join again
  pause, resume      Stops letting new accounts in, or starts again`

const [command = 'list', account] = process.argv.slice(2)

try {
  const db = openAuthDbBesideServer(AUTH_DB)
  const members = new Members(db)
  switch (command) {
    case 'list':
      await list(members)
      break
    case 'let-in':
      members.letIn(await didOf(needed(account)))
      console.log(`${account} can sign in`)
      break
    case 'remove':
      if (!members.remove(await didOf(needed(account)))) throw new Error(`${account} never signed in`)
      console.log(`${account} is signed out, and can't sign in again`)
      break
    case 'forget':
      if (!members.forget(await didOf(needed(account)))) throw new Error(`${account} never signed in`)
      console.log(`${account} is signed out and forgotten. Backups still have it for 14 days`)
      break
    case 'pause':
    case 'resume':
      members.setPaused(command === 'pause')
      console.log(command === 'pause' ? 'New accounts will wait' : 'New accounts can join')
      break
    default:
      console.log(USAGE)
  }
  db.close()
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
}
await guardedFetch.close()

async function list(members: Members): Promise<void> {
  const index = existsSync(INDEX_DB) ? openIndexReadonly(INDEX_DB) : null
  // Those still waiting may not be in the index.
  const nameOf = async (did: string) =>
    (index && getAccount(index, did)?.handle) ?? (await resolveIdentity(did).catch(() => null))?.handle ?? did
  const minute = (time: string | null) => time?.slice(0, 16).replace('T', ' ') ?? ''
  console.table(
    await Promise.all(
      members.list().map(async (member) => ({
        account: await nameOf(member.did),
        status: isIn(member) ? 'joined' : member.removed_at ? 'removed' : 'waiting',
        asked: minute(member.requested_at),
        joined: minute(member.joined_at),
      })),
    ),
  )
  const { joined, waiting } = members.counts()
  console.log(`${joined} joined, ${waiting} waiting. Times are in UTC.${members.isPaused() ? ' New accounts are paused.' : ''}`)
}

function needed(name: string | undefined): string {
  if (!name) throw new Error(USAGE)
  return name
}
