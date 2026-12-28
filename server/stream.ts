import { type DelEvent, Jetstream, type JetstreamConsumer, LexIndexer } from '@bsky/jetstream'
import annotation from '../shared/lexicons/com/kipclip/annotation.ts'
import bookmark from '../shared/lexicons/community/lexicon/bookmarks/bookmark.ts'
import card from '../shared/lexicons/network/cosmik/card.ts'
import { getAccount, setAccountStatus } from './accounts.ts'
import { hasDueFailures, refreshIdentity, retryFailures, syncRepo } from './backfill.ts'
import { FAILURE_CHECK_MS, JETSTREAM_URL } from './config.ts'
import { loadCursor, SAVES_STREAM, saveCursor } from './cursor.ts'
import { type Db } from './db.ts'
import { deleteRecord, putRecord, type RecordRef, SAVE_COLLECTIONS, type SaveCollection } from './records.ts'

export interface SyncActions {
  refreshIdentity: typeof refreshIdentity
  syncRepo: typeof syncRepo
}

/** Applies stream events to the index. Every handler is safe to repeat. */
export function createIndexer(db: Db, actions: SyncActions = { refreshIdentity, syncRepo }): LexIndexer {
  // One account's events run in order, so a slow repo read can't overwrite a later event.
  const indexer = new LexIndexer({ keyOf: (event) => event.did })

  for (const collection of [bookmark, annotation, card]) {
    indexer.commit({
      collection,
      validateRecord: false, // putRecord checks the fields we use, for backfill and stream alike
      handlers: {
        put: async (event) => {
          const isNew = !getAccount(db, event.did)
          putRecord(db, toRef(event), event.record)
          if (isNew && getAccount(db, event.did)) await actions.refreshIdentity(db, event.did)
        },
        del: (event) => deleteRecord(db, toRef(event)),
      },
    })
  }

  return indexer
    .onValidationError((event) => deleteRecord(db, toRef(event)))
    .identity(async ({ did }) => {
      if (getAccount(db, did)) await actions.refreshIdentity(db, did)
    })
    .account(async ({ did, active, status }) => {
      const account = getAccount(db, did)
      if (!account) return
      setAccountStatus(db, did, active ? 'active' : (status ?? 'inactive'))
      // Records may have changed, or never been readable, while it was away.
      if (active && account.status !== 'active') await actions.syncRepo(db, did, SAVE_COLLECTIONS)
    })
    .sync(async ({ did }) => {
      // The stream lost track of this repo, so its events alone are not enough.
      if (getAccount(db, did)) await actions.syncRepo(db, did, SAVE_COLLECTIONS)
    })
}

/** The indexer only hands over events from the collections registered above. */
function toRef({ did, collection, rkey }: Pick<DelEvent, 'did' | 'collection' | 'rkey'>): RecordRef {
  return { did, collection: collection as SaveCollection, rkey }
}

/** Follows saves, and reads repos that failed before when they are due. */
export async function followSaves(db: Db, signal: AbortSignal, checkMs = FAILURE_CHECK_MS) {
  while (true) {
    const due = new AbortController()
    const checking = setInterval(() => hasDueFailures(db) && due.abort(), checkMs)
    const outcome = await followStream(db, SAVES_STREAM, createIndexer(db), AbortSignal.any([signal, due.signal]))
      .finally(() => clearInterval(checking))
    if (outcome !== 'stopped' || signal.aborted) return outcome
    // The stream then resumes from before this began, so an old listing never overwrites a newer event.
    await retryFailures(db, signal)
    if (signal.aborted) return 'stopped'
  }
}

/**
 * Follows a stream from its stored cursor until `signal` aborts. Resolves with 'cursor-rejected'
 * when the server can't resume from it. Then what the stream feeds has to be read again.
 */
export async function followStream(
  db: Db,
  stream: string,
  consumer: JetstreamConsumer,
  signal: AbortSignal,
): Promise<'stopped' | 'cursor-rejected'> {
  const futureCursor = new AbortController()
  try {
    await new Jetstream(JETSTREAM_URL).runner(consumer).live({
      cursor: {
        load: async () => loadCursor(db, stream)?.seq,
        save: async (seq) => saveCursor(db, stream, seq),
      },
      signal: AbortSignal.any([signal, futureCursor.signal]),
      onError: (err) => console.warn(`Jetstream: ${err.message}`),
      onInfo: ({ name, message }) => {
        console.warn(`Jetstream: ${name} ${message ?? ''}`)
        // The client would drop every event as already seen until the stream caught up.
        if (name === 'FutureCursor') futureCursor.abort()
      },
    })
  } catch (err) {
    if (signal.aborted) return 'stopped'
    if (futureCursor.signal.aborted) return 'cursor-rejected'
    // Hosted instances answer 400 CursorTooOld, but the client only sees the status.
    if (err instanceof Error && 'status' in err && err.status === 400) return 'cursor-rejected'
    throw err
  }
  if (signal.aborted) return 'stopped'
  if (futureCursor.signal.aborted) return 'cursor-rejected'
  throw new Error('Jetstream ended the stream')
}
