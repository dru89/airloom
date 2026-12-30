// Prints how much Strandline is used, for as long as it has been counted. Fly keeps only about 15 days.
import { openAuthDbBesideServer } from './auth-db.ts'
import { AUTH_DB } from './config.ts'
import { PAGES, Usage } from './usage.ts'

const [days = '30'] = process.argv.slice(2)

try {
  if (!/^[1-9]\d*$/.test(days)) throw new Error('Usage: npm run usage [days]')
  const db = openAuthDbBesideServer(AUTH_DB)
  const list = new Usage(db).byDay(Number(days))
  db.close()
  if (list.length === 0) console.log('Nothing has been counted yet')
  else {
    const views = list.map(({ day, totals }) => ({ day, pages: PAGES.map((page) => [page, totals[`view:${page}`]] as const) }))
    console.log('Page views')
    console.table(views.map(({ day, pages }) => ({ day, all: pages.reduce((sum, [, count]) => sum + count, 0), ...Object.fromEntries(pages) })))
    console.log('Actions')
    console.table(
      list.map(({ day, totals }) => ({
        day, 'sign-ins': totals.sign_in, 'new accounts': totals.new_account, saves: totals.save, edits: totals.edit, removals: totals.remove,
      })),
    )
    console.log('Days are in UTC. A day with nothing to count is left out.')
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
}
