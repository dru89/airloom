import { statSync } from 'node:fs'
import { stripVTControlCharacters, styleText } from 'node:util'
import { INDEX_DB } from './config.ts'
import { type Db, openIndexReadonly } from './db.ts'

const USAGE = `Usage: npm run cli <command>

  recent [count]     Newest saves (default 20)
  stats              Data volume, stream position and failed repos
  failures           Repos that could not be read, and why
  compare <a> <b>    Differences between two index files`

const [command, ...args] = process.argv.slice(2)

try {
  switch (command) {
    case 'recent':
      recent(openIndexReadonly(INDEX_DB), Number(args[0] ?? 20))
      break
    case 'stats':
      stats(openIndexReadonly(INDEX_DB))
      break
    case 'failures':
      failures(openIndexReadonly(INDEX_DB))
      break
    case 'compare':
      if (!args[0] || !args[1]) throw new Error('compare needs two files')
      compare(openIndexReadonly(args[0]), openIndexReadonly(args[1]))
      break
    default:
      console.log(USAGE)
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
}

function recent(db: Db, count: number): void {
  if (!Number.isInteger(count) || count < 1) throw new Error('count must be a positive number')
  const rows = db
    .prepare<[number], Record<string, string | null>>('SELECT * FROM visible_save ORDER BY saved_at DESC LIMIT ?')
    .all(count)
  for (const row of rows) {
    const title = row.saver_title || row.page_title
    const tags = (JSON.parse(row.tags!) as string[]).map((tag) => `#${tag}`).join(' ')
    const saver = row.handle ? `@${row.handle}` : row.did!
    console.log(styleText('bold', clean(title || row.original_url!)))
    if (title) console.log(`  ${clean(row.original_url!)}`)
    console.log(styleText('dim', `  ${row.saved_at} ${clean(saver)} via ${row.source} ${clean(tags)}`))
  }
}

function stats(db: Db): void {
  const one = (sql: string) => db.prepare(sql).pluck().get()
  const since = (days: number) => `saved_at > '${new Date(Date.now() - days * 86_400_000).toISOString()}'`

  console.log('Visible saves')
  console.table(
    db
      .prepare(
        `SELECT source, count(*) AS total, sum(${since(2)}) AS "48 hours", sum(${since(7)}) AS "7 days",
           sum(${since(30)}) AS "30 days", count(DISTINCT did) AS accounts, sum(saver_title IS NOT NULL) AS "with saver's title"
         FROM visible_save GROUP BY source`,
      )
      .all(),
  )
  console.log('Accounts')
  console.table(db.prepare('SELECT status, count(*) AS accounts, count(handle) AS "with handle" FROM account GROUP BY status').all())

  console.log(`Links:               ${one('SELECT count(DISTINCT link_id) FROM visible_save')}`)
  console.log(
    `With 2+ accounts:    ${one(`SELECT count(*) FROM (SELECT 1 FROM visible_save WHERE ${since(7)} GROUP BY link_id HAVING count(DISTINCT did) > 1)`)} in the last 7 days`,
  )
  console.log(`Annotations:         ${one('SELECT count(*) FROM annotation')}`)
  console.log(`Semble notes:        ${one('SELECT count(*) FROM note')}`)
  console.log(`Friends feed:        ${one('SELECT count(DISTINCT subject_did) FROM follow')} followed accounts, ${one('SELECT count(*) FROM share')} shares`)
  console.log(`File size:           ${(statSync(INDEX_DB).size / 1_000_000).toFixed(1)} MB`)
  for (const { stream, seq, updated_at } of db.prepare<[], any>('SELECT * FROM sync_cursor').all()) {
    console.log(`Cursor:              ${stream} at ${seq}, saved ${updated_at}`)
  }
  console.log(`Repos not readable:  ${one('SELECT count(DISTINCT did) FROM backfill_failure')}`)
}

function failures(db: Db): void {
  const rows = db.prepare<[], any>('SELECT * FROM backfill_failure ORDER BY error, did').all()
  for (const { did, collection, error, failed_at, attempts, retry_at } of rows) {
    console.log(`${did} ${collection}\n  ${clean(error)} (${failed_at}, attempt ${attempts}, next ${retry_at || 'now'})`)
  }
  console.log(`${rows.length} failures`)
}

/** Leaves out what may differ between rebuilds: ids, indexed_at and account details. */
function compare(a: Db, b: Db): void {
  const load = (db: Db) => {
    const saves = db
      .prepare<[], any>(
        `SELECT record_uri, created_at, json_array(normalized_url, original_url, tags, source, created_at) AS content
         FROM save JOIN link ON link.id = link_id`,
      )
      .all()
    const annotations = db
      .prepare<[], any>(
        `SELECT record_uri, created_at, json_array(subject_uri, title, description, note, created_at) AS content FROM annotation`,
      )
      .all()
    const notes = db.prepare<[], any>('SELECT record_uri, created_at, json_array(subject_uri, text, created_at) AS content FROM note').all()
    return new Map<string, { created_at: string; content: string }>([...saves, ...annotations, ...notes].map((row) => [row.record_uri, row]))
  }
  const failed = new Set(
    [a, b].flatMap((db) => db.prepare<[], string>("SELECT did || '/' || collection FROM backfill_failure").pluck().all()),
  )
  const [inA, inB] = [load(a), load(b)]

  let differences = 0
  let excused = 0
  for (const uri of new Set([...inA.keys(), ...inB.keys()])) {
    const [rowA, rowB] = [inA.get(uri), inB.get(uri)]
    if (rowA?.content === rowB?.content) continue
    const [, , did, collection] = uri.split('/')
    if (failed.has(`${did}/${collection}`)) {
      excused++
      continue
    }
    differences++
    const kind = !rowA ? 'only in second' : !rowB ? 'only in first' : 'changed'
    console.log(`${kind.padEnd(15)} ${clean(uri)} created ${(rowA ?? rowB)!.created_at}`)
  }
  console.log(`${inA.size} records in the first, ${inB.size} in the second`)
  console.log(`${differences} differences, plus ${excused} in repos that one of the rebuilds could not read`)
}

/** Network text can hold escape codes and newlines that would change what the terminal shows. */
function clean(text: string): string {
  return stripVTControlCharacters(text).replace(/\p{C}+/gu, ' ')
}
