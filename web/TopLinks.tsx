import type { PopularResponse } from '../shared/api.ts'
import { accountName, hostOf, withoutScheme } from './links.ts'
import { domainPath } from './names.tsx'
import { TITLES_POLL_MS, useGet } from './usePages.ts'
import { Week } from './Week.tsx'

const LINKS_SHOWN = 5

const pollAfter = ({ titlesPending }: PopularResponse) => (titlesPending ? TITLES_POLL_MS : null)

/** The top of Popular, small enough to sit beside something else. "friends" counts only accounts the viewer follows. */
export function TopLinks({ from, title }: { from: 'everyone' | 'friends'; title: string }) {
  const { data } = useGet<PopularResponse>(`/api/popular?from=${from}`, pollAfter)
  if (!data || data.links.length === 0) return null
  return (
    <aside className="panel top-links">
      <h2>{title}</h2>
      <ul>
        {data.links.slice(0, LINKS_SHOWN).map(({ url, pageTitle, savers }) => (
          <li key={url}>
            <span className="week" title={savers.map(accountName).join(', ')}><Week savers={savers} windowDays={data.windowDays} /></span>
            <div>
              <a className="title" href={url}>{pageTitle ?? withoutScheme(url)}</a>
              <p><a className="domain" href={domainPath(hostOf(url), from)}>{hostOf(url)}</a></p>
            </div>
          </li>
        ))}
      </ul>
      {from === 'everyone' && <a className="pill" href="/">See all of Popular</a>}
    </aside>
  )
}
