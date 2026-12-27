import { Jetstream } from '@bsky/jetstream'
import { JETSTREAM_URL } from './config.ts'
import { type Db, now } from './db.ts'

/** Sequence numbers belong to one Jetstream host, so the host is part of the cursor's name. */
export const SAVES_STREAM = `saves@${new URL(JETSTREAM_URL).host}`
export const CIRCLE_STREAM = `circle@${new URL(JETSTREAM_URL).host}`

/** The newest sequence number on the stream. */
export async function currentSeq(): Promise<number> {
  const events = new Jetstream(JETSTREAM_URL).live({ raw: true, signal: AbortSignal.timeout(15_000) })
  for await (const event of events) return event.seq
  throw new Error('Jetstream closed before sending an event')
}

export interface Cursor {
  seq: number
  updated_at: string
}

export function loadCursor(db: Db, stream: string): Cursor | undefined {
  return db.prepare<[string], Cursor>('SELECT seq, updated_at FROM sync_cursor WHERE stream = ?').get(stream)
}

export function saveCursor(db: Db, stream: string, seq: number, updatedAt = now()): void {
  db.prepare(
    `INSERT INTO sync_cursor (stream, seq, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (stream) DO UPDATE SET seq = excluded.seq, updated_at = excluded.updated_at`,
  ).run(stream, seq, updatedAt)
}
