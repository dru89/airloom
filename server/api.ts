import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { secureHeaders } from 'hono/secure-headers'
import type { ErrorResponse, PopularResponse } from '../shared/api.ts'
import { POPULAR_WINDOW_DAYS } from './config.ts'
import type { Db } from './db.ts'
import type { PageFetcher } from './pages.ts'
import { popularLinks } from './popular.ts'

/** `getDb` returns null while the index is being rebuilt. */
export function createApp(getDb: () => Db | null, pages: PageFetcher): Hono {
  const app = new Hono()
  app.use(
    secureHeaders({
      // React sets style attributes from script, which style-src does not cover.
      contentSecurityPolicy: { defaultSrc: ["'self'"], baseUri: ["'none'"], frameAncestors: ["'none'"] },
      referrerPolicy: 'no-referrer',
      strictTransportSecurity: false,
    }),
  )

  app.get('/api/popular', (c) => {
    const db = getDb()
    if (!db) {
      const message = 'Airloom is reading saves from the network. This takes a few minutes.'
      return c.json<ErrorResponse>({ error: 'index_not_ready', message }, 503)
    }
    const links = popularLinks(db)
    const titlesPending = pages.request(db, links)
    return c.json<PopularResponse>({
      windowDays: POPULAR_WINDOW_DAYS,
      links: links.map(({ url, pageTitle, pageDescription, savers }) => ({ url, pageTitle, pageDescription, savers })),
      titlesPending,
    })
  })

  app.all('/api/*', (c) => c.json<ErrorResponse>({ error: 'not_found', message: 'No such route' }, 404))
  app.use(serveStatic({ root: './dist' }))
  return app
}
