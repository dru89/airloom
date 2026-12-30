import { isDatetimeString } from '@atproto/lex'
import * as annotation from '../shared/lexicons/com/kipclip/annotation.ts'
import * as bookmark from '../shared/lexicons/community/lexicon/bookmarks/bookmark.ts'
import * as card from '../shared/lexicons/network/cosmik/card.ts'
import { ensureAccount } from './accounts.ts'
import { type Db, now } from './db.ts'
import { isHiddenLink } from './hidden.ts'
import { normalizeUrl } from './normalize-url.ts'
import { tidToMs } from './tid.ts'

export const BOOKMARK = bookmark.$nsid
export const ANNOTATION = annotation.$nsid
export const CARD = card.$nsid
export const SAVE_COLLECTIONS = [BOOKMARK, ANNOTATION, CARD] as const
export type SaveCollection = (typeof SAVE_COLLECTIONS)[number]

/** Where each collection's records are kept. A card is a saved link or a note on one. */
const TABLES: Record<SaveCollection, readonly string[]> = { [BOOKMARK]: ['save'], [ANNOTATION]: ['annotation'], [CARD]: ['save', 'note'] }

export interface RecordRef {
  did: string
  collection: SaveCollection
  rkey: string
}

/** Why a record was not indexed. */
export type SkipReason = 'unreadable record' | 'not a URL or note card' | 'a note with no card or no text' | 'no http(s) link' | 'no usable time' | 'annotates another account'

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

interface NoteFields {
  subjectUri: string
  text: string
  createdAt: string
}

type Parsed = { save: SaveFields } | { note: NoteFields } | { annotation: AnnotationFields } | { skip: SkipReason }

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
    else if ('note' in parsed) putNote(db, ref, parsed.note)
    else putAnnotation(db, ref, parsed.annotation)
  })()
  return null
}

export function deleteRecord(db: Db, ref: RecordRef): void {
  for (const table of TABLES[ref.collection]) db.prepare(`DELETE FROM ${table} WHERE record_uri = ?`).run(recordUri(ref))
}

/** Every indexed record of one collection in one repo. */
export function listRecordUris(db: Db, did: string, collection: SaveCollection): string[] {
  return TABLES[collection].flatMap((table) =>
    db
      .prepare<[string, string], string>(`SELECT record_uri FROM ${table} WHERE did = ? AND record_uri LIKE ? || '%'`)
      .pluck()
      .all(did, `at://${did}/${collection}/`),
  )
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
      if (record.type === 'NOTE') return parseNote(ref, record)
      if (record.type !== 'URL') return { skip: 'not a URL or note card' }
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

/** A note on a card. Like an annotation, it counts only on the same account's card. */
function parseNote(ref: RecordRef, record: Record<string, unknown>): Parsed {
  const subjectUri = isObject(record.parentCard) ? text(record.parentCard.uri) : null
  const words = isObject(record.content) ? text(record.content.text)?.trim() : null
  if (!subjectUri || !words) return { skip: 'a note with no card or no text' }
  if (!subjectUri.startsWith(`at://${ref.did}/`)) return { skip: 'annotates another account' }
  const createdAt = recordTime(ref.rkey, record.createdAt)
  return createdAt ? { note: { subjectUri, text: words, createdAt } } : { skip: 'no usable time' }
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

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** createdAt, or the time in the record key when it is missing or bad. Never the time we read it. */
export function recordTime(rkey: string, createdAt: unknown): string | null {
  const ms = isDatetimeString(createdAt) ? Date.parse(createdAt) : tidToMs(rkey)
  return ms === null || Number.isNaN(ms) ? null : new Date(ms).toISOString()
}

/** The id of a link, adding it if it is new. */
export function ensureLink(db: Db, normalizedUrl: string): number {
  // The no-op update makes RETURNING give back the id of a link that already exists.
  return db
    .prepare<[string, 0 | 1], number>(
      `INSERT INTO link (normalized_url, is_hidden) VALUES (?, ?)
       ON CONFLICT (normalized_url) DO UPDATE SET normalized_url = excluded.normalized_url
       RETURNING id`,
    )
    .pluck()
    .get(normalizedUrl, isHiddenLink(db, normalizedUrl) ? 1 : 0)!
}

function putSave(db: Db, ref: RecordRef, save: SaveFields): void {
  const linkId = ensureLink(db, save.normalizedUrl)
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

function putNote(db: Db, ref: RecordRef, note: NoteFields): void {
  db.prepare(
    `INSERT INTO note (record_uri, did, subject_uri, text, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (record_uri) DO UPDATE SET
       subject_uri = excluded.subject_uri, text = excluded.text, created_at = excluded.created_at`,
  ).run(recordUri(ref), ref.did, note.subjectUri, note.text, note.createdAt)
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
