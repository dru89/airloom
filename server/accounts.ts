import { type Db } from './db.ts'
import { type Identity } from './identity.ts'

export function ensureAccount(db: Db, did: string): void {
  db.prepare('INSERT INTO account (did) VALUES (?) ON CONFLICT DO NOTHING').run(did)
}

export function getAccount(db: Db, did: string) {
  return db
    .prepare<[string], { handle: string | null; pds_url: string | null; status: string }>(
      'SELECT handle, pds_url, status FROM account WHERE did = ?',
    )
    .get(did)
}

/** An active account, by DID or verified handle. */
export function findAccount(db: Db, didOrHandle: string) {
  const column = didOrHandle.startsWith('did:') ? 'did' : 'handle'
  return db
    .prepare<[string], { did: string; handle: string | null }>(`SELECT did, handle FROM account WHERE ${column} = ? AND status = 'active'`)
    .get(column === 'did' ? didOrHandle : didOrHandle.toLowerCase())
}

export function setIdentity(db: Db, did: string, { pdsUrl, handle }: Identity): void {
  db.prepare('UPDATE account SET pds_url = ?, handle = ? WHERE did = ?').run(pdsUrl, handle, did)
}

/** A deleted account loses everything. Any other status only changes whether its saves show. */
export function setAccountStatus(db: Db, did: string, status: string): void {
  if (status !== 'deleted') {
    db.prepare('UPDATE account SET status = ? WHERE did = ?').run(status, did)
    return
  }
  db.transaction(() => {
    for (const table of ['save', 'annotation', 'note', 'share', 'backfill_failure', 'account']) {
      db.prepare(`DELETE FROM ${table} WHERE did = ?`).run(did)
    }
    db.prepare('DELETE FROM follow WHERE follower_did = ?').run(did)
  })()
}
