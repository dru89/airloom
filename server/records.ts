import { isDatetimeString, isTidString } from '@atproto/lex'
import * as annotation from '../shared/lexicons/com/kipclip/annotation.ts'
import * as bookmark from '../shared/lexicons/community/lexicon/bookmarks/bookmark.ts'
import * as card from '../shared/lexicons/network/cosmik/card.ts'
import { ensureAccount } from './accounts.ts'
import { type Db, now } from './db.ts'
import { normalizeUrl } from './normalize-url.ts'

export const BOOKMARK = bookmark.$nsid
export const ANNOTATION = annotation.$nsid
export const CARD = card.$nsid
export const SAVE_COLLECTIONS = [BOOKMARK, ANNOTATION, CARD] as const
export type SaveCollection = (typeof SAVE_COLLECTIONS)[number]

export interface RecordRef {
  did: string
  collection: SaveCollection
  rkey: string
}

/** Why a record was not indexed. */
export type SkipReason = 'unreadable record' | 'not a URL card' | 'no http(s) link' | 'no usable time' | 'annotates another account'

interface SaveFields {
  source: 'community' | 'semble'
  originalUrl: string
  normalizedUrl: string
  tags: string[]
  createdAt: string
}

interface AnnotationFields {
  subjectUri: string
  title: string | null
  description: string | null
  note: string | null
  createdAt: string
}

type Parsed = { save: SaveFields } | { annotation: AnnotationFields } | { skip: SkipReason }

export function recordUri({ did, collection, rkey }: RecordRef): string {
  return `at://${did}/${collection}/${rkey}`
}

/**
 * Indexes a record as it now stands. A record that can't be used is skipped, and any earlier
 * version of it is removed. Safe to repeat.
 */
export function putRecord(db: Db, ref: RecordRef, value: unknown): SkipReason | null {
  const parsed = parseRecord(ref, value)
  if ('skip' in parsed) {
    deleteRecord(db, ref)
    return parsed.skip
  }
  db.transaction(() => {
    ensureAccount(db, ref.did)
    if ('save' in parsed) putSave(db, ref, parsed.save)
    else putAnnotation(db, ref, parsed.annotation)
  })()
  return null
}

export function deleteRecord(db: Db, ref: RecordRef): void {
  const table = ref.collection === ANNOTATION ? 'annotation' : 'save'
  db.prepare(`DELETE FROM ${table} WHERE record_uri = ?`).run(recordUri(ref))
}

/** Every indexed record of one collection in one repo. */
export function listRecordUris(db: Db, did: string, collection: SaveCollection): string[] {
  const table = collection === ANNOTATION ? 'annotation' : 'save'
  return db
    .prepare<[string, string], string>(`SELECT record_uri FROM ${table} WHERE did = ? AND record_uri LIKE ? || '%'`)
    .pluck()
    .all(did, `at://${did}/${collection}/`)
}

/**
 * Takes the fields we use from a record and checks only those. Real records often break their
 * lexicon somewhere harmless, so a bad field counts as missing and a bad field we don't use is
 * never looked at.
 */
export function parseRecord(ref: RecordRef, record: unknown): Parsed {
  if (!isObject(record)) return { skip: 'unreadable record' }
  switch (ref.collection) {
    case BOOKMARK: {
      const tags = Array.isArray(record.tags) ? record.tags.filter((tag) => typeof tag === 'string') : []
      return parseSave(ref, 'community', [record.subject], record.createdAt, tags)
    }
    case CARD: {
      if (record.type !== 'URL') return { skip: 'not a URL card' }
      const contentUrl = isObject(record.content) ? record.content.url : undefined
      return parseSave(ref, 'semble', [contentUrl, record.url], record.createdAt)
    }
    case ANNOTATION: {
      const subject = text(record.subject)
      if (!subject?.startsWith('at://')) return { skip: 'unreadable record' }
      // Otherwise anyone could retitle someone else's save.
      if (!subject.startsWith(`at://${ref.did}/`)) return { skip: 'annotates another account' }
      const createdAt = recordTime(ref.rkey, record.createdAt)
      if (!createdAt) return { skip: 'no usable time' }
      return {
        annotation: {
          subjectUri: subject,
          title: text(record.title),
          description: text(record.description),
          note: text(record.note),
          createdAt,
        },
      }
    }
  }
}

/** Saves the first of `urls` that is a web link. */
function parseSave(
  ref: RecordRef,
  source: SaveFields['source'],
  urls: unknown[],
  createdAt: unknown,
  tags: string[] = [],
): Parsed {
  for (const originalUrl of urls) {
    const normalizedUrl = typeof originalUrl === 'string' ? normalizeUrl(originalUrl) : null
    if (typeof originalUrl !== 'string' || !normalizedUrl) continue
    const time = recordTime(ref.rkey, createdAt)
    if (!time) return { skip: 'no usable time' }
    return { save: { source, originalUrl, normalizedUrl, tags, createdAt: time } }
  }
  return { skip: 'no http(s) link' }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** createdAt, or the time in the record key when it is missing or bad. Never the time we read it. */
function recordTime(rkey: string, createdAt: unknown): string | null {
  const ms = isDatetimeString(createdAt) ? Date.parse(createdAt) : tidToMs(rkey)
  return ms === null || Number.isNaN(ms) ? null : new Date(ms).toISOString()
}

const TID_ALPHABET = '234567abcdefghijklmnopqrstuvwxyz'

/** A TID is a base32 integer: microseconds since 1970, then 10 bits of clock id. */
function tidToMs(tid: string): number | null {
  if (!isTidString(tid)) return null
  let value = 0n
  for (const char of tid) value = value * 32n + BigInt(TID_ALPHABET.indexOf(char))
  return Number((value >> 10n) / 1000n)
}

function putSave(db: Db, ref: RecordRef, save: SaveFields): void {
  // The no-op update makes RETURNING give back the id of a link that already exists.
  const linkId = db
    .prepare<[string], number>(
      `INSERT INTO link (normalized_url) VALUES (?)
       ON CONFLICT (normalized_url) DO UPDATE SET normalized_url = excluded.normalized_url
       RETURNING id`,
    )
    .pluck()
    .get(save.normalizedUrl)
  // indexed_at stays as first seen when a record is updated or read again.
  db.prepare(
    `INSERT INTO save (record_uri, did, link_id, source, original_url, tags, created_at, indexed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (record_uri) DO UPDATE SET
       link_id = excluded.link_id, original_url = excluded.original_url,
       tags = excluded.tags, created_at = excluded.created_at`,
  ).run(
    recordUri(ref), ref.did, linkId, save.source, save.originalUrl,
    JSON.stringify(save.tags), save.createdAt, now(),
  )
}

function putAnnotation(db: Db, ref: RecordRef, a: AnnotationFields): void {
  db.prepare(
    `INSERT INTO annotation (record_uri, did, subject_uri, title, description, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (record_uri) DO UPDATE SET
       subject_uri = excluded.subject_uri, title = excluded.title, description = excluded.description,
       note = excluded.note, created_at = excluded.created_at`,
  ).run(recordUri(ref), ref.did, a.subjectUri, a.title, a.description, a.note, a.createdAt)
}
