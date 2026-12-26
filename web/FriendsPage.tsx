import type { FeedActivity, FeedLink, FeedResponse } from '../shared/api.ts'
import { accountName, hostOf, withoutScheme } from './links.ts'
import { usePages } from './usePages.ts'
import { TITLES_POLL_MS } from './usePopular.ts'

const NAMES_SHOWN = 3
const READING_POLL_MS = 3_000

const pollAfter = (page: FeedResponse) => (page.titlesPending ? TITLES_POLL_MS : page.reading ? READING_POLL_MS : null)

export function FriendsPage() {
  const { pages, hasMore, message, showMore } = usePages<FeedResponse>('/api/feed', pollAfter)
  const links = pages?.flatMap((page) => page.links)
  const reading = pages?.[0]?.reading
  return (
    <>
      <header>
        <h1>Friends</h1>
        <p>Links saved or shared by accounts you follow on Bluesky.</p>
      </header>
      {message && <p role="status">{message}</p>}
      {!pages && !message && <p role="status">Loading…</p>}
      {reading && (
        <p className="hint" role="status">
          {reading.total > 0 ? `Reading the accounts you follow: ${reading.done} of ${reading.total}` : 'Finding the accounts you follow…'}
        </p>
      )}
      {links?.length === 0 && !reading && <p>No links yet. They appear here when someone you follow saves or shares one.</p>}
      <ul className="links">
        {links?.map((link) => <Entry key={link.url} link={link} />)}
      </ul>
      {hasMore && <button className="quiet" onClick={showMore}>Show more</button>}
    </>
  )
}

function Entry({ link }: { link: FeedLink }) {
  return (
    <li>
      <a href={link.url}>
        <strong>{link.pageTitle ?? withoutScheme(link.url)}</strong> <span>{hostOf(link.url)}</span>
      </a>
      <p className="hint">
        <Accounts verb="Shared by" activity={link.activity.filter(({ kind }) => kind === 'share')} />
        <Accounts verb="Saved by" activity={link.activity.filter(({ kind }) => kind === 'save')} />
        <time dateTime={link.activity[0]!.at}>{ago(link.activity[0]!.at)}</time>
      </p>
    </li>
  )
}

function Accounts({ verb, activity }: { verb: string; activity: FeedActivity[] }) {
  if (activity.length === 0) return null
  const others = activity.length - NAMES_SHOWN
  return (
    <span>
      {verb}{' '}
      {activity.slice(0, NAMES_SHOWN).map((item, i) => (
        <span key={item.did}>
          {i > 0 && ', '}
          {item.postUrl ? <a href={item.postUrl}>{accountName(item)}</a> : accountName(item)}
        </span>
      ))}
      {others > 0 && ` and ${others} more`}
    </span>
  )
}

function ago(time: string): string {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(time)) / 60_000))
  if (minutes < 60) return `${minutes}m ago`
  return minutes < 1_440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1_440)}d ago`
}
