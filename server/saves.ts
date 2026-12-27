import type { Client } from '@atproto/lex'
import annotationSchema from '../shared/lexicons/com/kipclip/annotation.ts'
import bookmarkSchema from '../shared/lexicons/community/lexicon/bookmarks/bookmark.ts'
import type { EditSaveRequest, NewSaveRequest, OwnSave } from '../shared/api.ts'
import { SAVES_PAGE_SIZE } from './config.ts'
import { type Db, now } from './db.ts'
import { FROM_DOMAIN } from './domain.ts'
import { normalizeUrl } from './normalize-url.ts'
import { ANNOTATION, BOOKMARK, deleteRecord, putRecord, recordUri } from './records.ts'
import { readRecord } from './repo.ts'
import { newTid } from './tid.ts'

/** Something about the request the person can fix. The message is shown to them. */
export class InvalidSaveError extends Error {}
export class SaveNotFoundError extends Error {}

/** Gives the index, or null during a rebuild. Ask again after waiting, since it can be replaced. */
type GetDb = () => Db | null

interface Row {
  record_uri: string
  link_id: number
  source: 'community' | 'semble'
  original_url: string
  tags: string
  saved_at: string
  saver_title: string | null
  saver_description: string | null
  page_title: string | null
}

export interface SavesPage {
  saves: OwnSave[]
  cursor: string | null
  /** Links here with no saver's title, which will show their page's title. */
  untitled: { id: number; url: string }[]
}

/** One account's saves, newest first, from one domain or all of them. */
export function listSaves(db: Db, did: string, { cursor, domain }: { cursor?: string; domain?: string } = {}): SavesPage {
  // A cursor is the time and record of the last save shown.
  const [time, uri] = cursor?.split('|') ?? []
  const rows = db
    .prepare<object, Row>(
      `SELECT * FROM visible_save
       WHERE did = @did AND (saved_at, record_uri) < (@time, @uri) ${domain === undefined ? '' : `AND ${FROM_DOMAIN}`}
       ORDER BY saved_at DESC, record_uri DESC LIMIT @limit`,
    )
    .all({ did, time: time ?? '~', uri: uri ?? '', limit: SAVES_PAGE_SIZE + 1, ...(domain !== undefined && { domain }) }) // ~ sorts after every time
  const page = rows.slice(0, SAVES_PAGE_SIZE)
  const last = page.at(-1)
  return {
    saves: page.map((row) => ({
      rkey: row.record_uri.slice(row.record_uri.lastIndexOf('/') + 1),
      source: row.source,
      url: row.original_url,
      tags: JSON.parse(row.tags),
      savedAt: row.saved_at,
      saverTitle: row.saver_title || null,
      saverDescription: row.saver_description || null,
      pageTitle: row.page_title,
    })),
    untitled: page.filter((row) => !row.saver_title).map((row) => ({ id: row.link_id, url: row.original_url })),
    cursor: rows.length > page.length && last ? `${last.saved_at}|${last.record_uri}` : null,
  }
}

/** How many saves an account has from a domain. Saving a link twice counts twice, as in the list. */
export function countSaves(db: Db, did: string, domain: string): number {
  return db
    .prepare<object, number>(`SELECT count(*) FROM visible_save WHERE did = @did AND ${FROM_DOMAIN}`)
    .pluck()
    .get({ did, domain })!
}

/**
 * Writes a community bookmark, with an annotation beside it if there is a title or description.
 * Saving a link again is fine: it makes a second save.
 */
export async function createSave(repo: Client, getDb: GetDb, input: NewSaveRequest): Promise<string> {
  const did = repo.assertDid
  const url = input.url.trim()
  if (!normalizeUrl(url)) throw new InvalidSaveError('Enter a web address that starts with http:// or https://')

  const rkey = newTid()
  const createdAt = now()
  const tags = [...new Set((input.tags ?? []).map((tag) => tag.trim()).filter(Boolean))]
  const bookmark = { $type: BOOKMARK, subject: url, createdAt, ...(tags.length > 0 && { tags }) }
  const words = { title: clean(input.title), description: clean(input.description) }
  const annotation =
    words.title || words.description
      ? withWords({ $type: ANNOTATION, subject: recordUri({ did, collection: BOOKMARK, rkey }), createdAt }, words)
      : null

  const validBookmark = validate(bookmarkSchema, bookmark)
  const validAnnotation = annotation && validate(annotationSchema, annotation)
  await repo.applyWrites((op) => [
    op.create(bookmarkSchema, validBookmark, { rkey }),
    ...(validAnnotation ? [op.create(annotationSchema, validAnnotation, { rkey })] : []),
  ])

  // The stream will say the same thing in a moment. Not needed if a rebuild has just begun.
  const db = getDb()
  if (db) {
    putRecord(db, { did, collection: BOOKMARK, rkey }, bookmark)
    if (annotation) putRecord(db, { did, collection: ANNOTATION, rkey }, annotation)
  }
  return rkey
}

/** Changes the saver's title or description. Anything left out of `input` stays as it is. */
export async function editSave(repo: Client, getDb: GetDb, rkey: string, input: EditSaveRequest): Promise<void> {
  const did = repo.assertDid
  const subject = recordUri({ did, collection: BOOKMARK, rkey })
  const ref = { did, collection: ANNOTATION, rkey } as const
  // Read from the repo, not the index: kipclip may have written fields we don't store.
  const [bookmark, existing] = await Promise.all([readRecord(repo, BOOKMARK, rkey), readRecord(repo, ANNOTATION, rkey)])
  if (!bookmark) throw new SaveNotFoundError('This save no longer exists')

  const words: Words = {}
  if (input.title !== undefined) words.title = clean(input.title)
  if (input.description !== undefined) words.description = clean(input.description)
  const base = existing?.value ?? (await otherAnnotation(repo, getDb(), subject)) ?? { $type: ANNOTATION, subject, createdAt: now() }
  const annotation = withWords(base, words)
  if (!existing && !annotation.title && !annotation.description) return

  const valid = validate(annotationSchema, annotation)
  // Either way this fails if another app wrote the annotation since we read it.
  if (existing) await repo.putRecord(valid, rkey, { swapRecord: existing.cid })
  else await repo.createRecord(valid, rkey)
  const db = getDb()
  if (db) putRecord(db, ref, annotation)
}

/** Deletes a community save and every annotation of it. */
export async function deleteSave(repo: Client, getDb: GetDb, rkey: string): Promise<void> {
  const did = repo.assertDid
  const annotationKeys = new Set([rkey, ...annotationKeysFor(getDb(), recordUri({ did, collection: BOOKMARK, rkey }))])
  // Deleting a record that is already gone fails the whole batch, so look first.
  const [bookmark, ...annotations] = await Promise.all([
    readRecord(repo, BOOKMARK, rkey),
    ...[...annotationKeys].map(async (key) => ((await readRecord(repo, ANNOTATION, key)) ? key : null)),
  ])
  const found = annotations.filter((key) => key !== null)
  if (bookmark || found.length > 0) {
    await repo.applyWrites((op) => [
      ...(bookmark ? [op.delete(bookmarkSchema, { rkey })] : []),
      ...found.map((key) => op.delete(annotationSchema, { rkey: key })),
    ])
  }
  const db = getDb()
  if (!db) return
  deleteRecord(db, { did, collection: BOOKMARK, rkey })
  for (const key of annotationKeys) deleteRecord(db, { did, collection: ANNOTATION, rkey: key })
}

/** An annotation some app wrote under another key. Its contents move to the key kipclip reads. */
async function otherAnnotation(repo: Client, db: Db | null, subject: string): Promise<Record<string, unknown> | null> {
  const [key] = annotationKeysFor(db, subject)
  return key === undefined ? null : ((await readRecord(repo, ANNOTATION, key))?.value ?? null)
}

function annotationKeysFor(db: Db | null, subject: string): string[] {
  const uris = db
    ?.prepare<[string], string>('SELECT record_uri FROM annotation WHERE subject_uri = ? ORDER BY created_at DESC')
    .pluck()
    .all(subject)
  return (uris ?? []).map((uri) => uri.slice(uri.lastIndexOf('/') + 1))
}

interface Words {
  title?: string | null
  description?: string | null
}

/** A copy of a record with these fields set, or removed where null. */
function withWords(record: Record<string, unknown>, words: Words): Record<string, unknown> {
  const merged = { ...record, ...words }
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== null && value !== undefined))
}

function clean(text: string | null | undefined): string | null {
  return text?.trim() || null
}

function validate<T>(schema: { $safeParse(value: unknown): { success: true; value: T } | { success: false; reason: Error } }, record: unknown): T {
  const result = schema.$safeParse(record)
  if (!result.success) throw new InvalidSaveError(`This can't be saved: ${result.reason.message}`)
  return result.value
}
