import type { ReactNode } from 'react'
import type { DomainList, FeedActivity, FeedLink, FeedResponse } from '../shared/api.ts'
import { AccountName, LinkTitle } from './names.tsx'
import { READING_POLL_MS, TITLES_POLL_MS, type usePages } from './usePages.ts'

const NAMES_SHOWN = 3

export const pollFeed = (page: FeedResponse) => (page.titlesPending ? TITLES_POLL_MS : page.reading ? READING_POLL_MS : null)

interface LinkListProps {
  feed: ReturnType<typeof usePages<FeedResponse>>
  /** Which list a domain opens, or null when every link here is from the page's own domain. */
  list: DomainList | null
  /** Says who saved or posted a link. */
  who: (activity: FeedActivity[]) => ReactNode
  empty: string
}

/** Links with what accounts did with them, a page at a time. */
export function LinkList({ feed: { pages, hasMore, message, showMore }, list, who, empty }: LinkListProps) {
  const links = pages?.flatMap((page) => page.links)
  const reading = pages?.[0]?.reading
  return (
    <>
      {message && <p role="status">{message}</p>}
      {!pages && !message && <p role="status">Loading…</p>}
      {reading && (
        <p className="hint" role="status">
          {reading.total > 0 ? `Reading the accounts you follow: ${reading.done} of ${reading.total}` : 'Finding the accounts you follow…'}
        </p>
      )}
      {links?.length === 0 && !reading && <p>{empty}</p>}
      <ul className="links">
        {links?.map((link) => <Entry key={link.url} link={link} list={list} who={who} />)}
      </ul>
      {hasMore && <button className="quiet" onClick={showMore}>Show more</button>}
    </>
  )
}

function Entry({ link, list, who }: { link: FeedLink; list: DomainList | null; who: LinkListProps['who'] }) {
  const { at } = link.activity[0]! // newest first
  return (
    <li>
      <LinkTitle url={link.url} title={link.pageTitle} list={list} />
      <p className="hint">
        <span>{who(link.activity)}</span>
        <time dateTime={at}>{ago(at)}</time>
      </p>
    </li>
  )
}

/** "@one saved this · @two saved and posted this", naming each account once. */
export function eachAccount(activity: FeedActivity[]): ReactNode {
  const accounts = [...Map.groupBy(activity, ({ did }) => did).values()]
  const others = accounts.length - NAMES_SHOWN
  return (
    <>
      {accounts.slice(0, NAMES_SHOWN).map((theirs, i) => (
        <span key={theirs[0]!.did}>
          {i > 0 && ' · '}
          <AccountName account={theirs[0]!} /> {whatTheyDid(theirs)} this
        </span>
      ))}
      {others > 0 && ` · ${others} more`}
    </>
  )
}

/** "Saved by @one, @two and 3 more", for a list that holds only saves. */
export function savedBy(activity: FeedActivity[]): ReactNode {
  const others = activity.length - NAMES_SHOWN
  return (
    <>
      Saved by{' '}
      {activity.slice(0, NAMES_SHOWN).map((save, i) => (
        <span key={save.did}>
          {i > 0 && ', '}
          <AccountName account={save} />
        </span>
      ))}
      {others > 0 && ` and ${others} more`}
    </>
  )
}

/** "saved", "posted" or "saved and posted". The word "posted" opens the Bluesky post. */
export function whatTheyDid(activity: FeedActivity[]): ReactNode {
  const share = activity.find(({ kind }) => kind === 'share')
  const saved = activity.some(({ kind }) => kind === 'save')
  return (
    <>
      {saved && 'saved'}
      {saved && share && ' and '}
      {share && <a href={share.postUrl!}>posted</a>}
    </>
  )
}

function ago(time: string): string {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(time)) / 60_000))
  if (minutes < 60) return `${minutes}m ago`
  return minutes < 1_440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1_440)}d ago`
}
