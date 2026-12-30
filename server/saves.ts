import type { Client } from '@atproto/lex'
import annotationSchema from '../shared/lexicons/com/kipclip/annotation.ts'
import bookmarkSchema from '../shared/lexicons/community/lexicon/bookmarks/bookmark.ts'
import type { EditSaveRequest, NewSaveRequest, OwnSave, TagsResponse } from '../shared/api.ts'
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

/** Everything about a save that a search looks through. */
const SEARCHED = "concat_ws(' ', original_url, saver_title, page_title, saver_note, saver_description, tags)"
const SEARCH_WORDS = 8

interface Row {
  record_uri: string
  link_id: number
  source: 'community' | 'semble'
  original_url: string
  tags: string
  saved_at: string
  saver_title: string | null
  saver_description: string | null
  saver_note: string | null
  page_title: string | null
}

export interface SavesPage {
  saves: OwnSave[]
  cursor: string | null
  /** Links here with no saver's title, which will show their page's title. */
  untitled: { id: number; url: string }[]
}

interface SavesFilter {
  cursor?: string
  domain?: string
  /** Normalized. */
  url?: string
  tag?: string
  /** Every word must be somewhere in the save. */
  search?: string
}

/** One account's saves, newest first: all of them, or those that match every filter given. */
export function listSaves(db: Db, did: string, { cursor, domain, url, tag, search = '' }: SavesFilter = {}): SavesPage {
  // A cursor is the time and record of the last save shown.
  const [time, uri] = cursor?.split('|') ?? []
  const words = search.split(/\s+/).filter(Boolean).slice(0, SEARCH_WORDS)
  const rows = db
    .prepare<object, Row>(
      `SELECT * FROM visible_save
       WHERE did = @did AND (saved_at, record_uri) < (@time, @uri) ${domain === undefined ? '' : `AND ${FROM_DOMAIN}`}
         ${url === undefined ? '' : 'AND link_id = (SELECT id FROM link WHERE normalized_url = @url)'}
         ${tag === undefined ? '' : 'AND EXISTS (SELECT 1 FROM json_each(tags) WHERE value = @tag)'}
         ${words.map((_, i) => `AND ${SEARCHED} LIKE @word${i} ESCAPE '\\'`).join(' ')}
       ORDER BY saved_at DESC, record_uri DESC LIMIT @limit`,
    )
    .all({
      did,
      time: time ?? '~', // sorts after every time
      uri: uri ?? '',
      limit: SAVES_PAGE_SIZE + 1,
      ...(domain !== undefined && { domain }),
      ...(url !== undefined && { url }),
      ...(tag !== undefined && { tag }),
      ...Object.fromEntries(words.map((word, i) => [`word${i}`, `%${word.replace(/[\\%_]/g, '\\$&')}%`])),
    })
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
      saverNote: row.saver_note || null,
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
 * Every tag on an account's community saves, with how many saves have it. The most used come first,
 * after those used on links from `domain`, if one is given.
 */
export function listTags(db: Db, did: string, domain: string | null = null): TagsResponse['tags'] {
  return db
    .prepare<object, TagsResponse['tags'][number]>(
      `SELECT tag.value AS name, count(DISTINCT record_uri) AS count FROM visible_save, json_each(tags) AS tag
       WHERE did = @did AND source = 'community' GROUP BY tag.value
       ORDER BY ${domain === null ? '' : `sum(${FROM_DOMAIN}) DESC,`} count DESC, max(saved_at) DESC, tag.value`,
    )
    .all({ did, ...(domain !== null && { domain }) })
}

/**
 * Writes a community bookmark, with an annotation beside it if there is a title, description or note.
 * Saving a link again is fine: it makes a second save.
 */
export async function createSave(repo: Client, getDb: GetDb, input: NewSaveRequest): Promise<string> {
  const did = repo.assertDid
  const url = input.url.trim()
  if (!normalizeUrl(url)) throw new InvalidSaveError('Enter a web address that starts with http:// or https://')

  const rkey = newTid()
  const createdAt = now()
  const tags = cleanTags(input.tags ?? [])
  const bookmark = { $type: BOOKMARK, subject: url, createdAt, ...(tags.length > 0 && { tags }) }
  const words = { title: clean(input.title), description: clean(input.description), note: clean(input.note) }
  const annotation =
    words.title || words.description || words.note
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

/** Changes the saver's title, description, note or tags. Anything left out of `input` stays as it is. */
export async function editSave(repo: Client, getDb: GetDb, rkey: string, input: EditSaveRequest): Promise<void> {
  const did = repo.assertDid
  const subject = recordUri({ did, collection: BOOKMARK, rkey })
  const ref = { did, collection: ANNOTATION, rkey } as const
  // Read from the repo, not the index: kipclip may have written fields we don't store.
  const [bookmark, existing] = await Promise.all([readRecord(repo, BOOKMARK, rkey), readRecord(repo, ANNOTATION, rkey)])
  if (!bookmark) throw new SaveNotFoundError('This save no longer exists')
  if (input.tags) await editTags(repo, getDb, rkey, bookmark, cleanTags(input.tags))

  const words: Words = {}
  if (input.title !== undefined) words.title = clean(input.title)
  if (input.description !== undefined) words.description = clean(input.description)
  if (input.note !== undefined) words.note = clean(input.note)
  const base = existing?.value ?? (await otherAnnotation(repo, getDb(), subject)) ?? { $type: ANNOTATION, subject, createdAt: now() }
  const annotation = withWords(base, words)
  if (!existing && !annotation.title && !annotation.description && !annotation.note) return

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

/** Tags are on the bookmark itself, unlike the rest. Everything else in it stays as it is. */
async function editTags(repo: Client, getDb: GetDb, rkey: string, { cid, value }: NonNullable<Awaited<ReturnType<typeof readRecord>>>, tags: string[]) {
  if (JSON.stringify(tags) === JSON.stringify(value.tags ?? [])) return
  const { tags: _old, ...rest } = value
  const bookmark = { ...rest, ...(tags.length > 0 && { tags }) }
  await repo.putRecord(validate(bookmarkSchema, bookmark), rkey, { swapRecord: cid })
  const db = getDb()
  if (db) putRecord(db, { did: repo.assertDid, collection: BOOKMARK, rkey }, bookmark)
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
  note?: string | null
}

/** A copy of a record with these fields set, or removed where null. */
function withWords(record: Record<string, unknown>, words: Words): Record<string, unknown> {
  const merged = { ...record, ...words }
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== null && value !== undefined))
}

function clean(text: string | null | undefined): string | null {
  return text?.trim() || null
}

function cleanTags(tags: string[]): string[] {
  return [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))]
}

function validate<T>(schema: { $safeParse(value: unknown): { success: true; value: T } | { success: false; reason: Error } }, record: unknown): T {
  const result = schema.$safeParse(record)
  if (!result.success) throw new InvalidSaveError(`Strandline can’t save this: ${result.reason.message}`)
  return result.value
}
