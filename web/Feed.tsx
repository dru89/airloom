import { Fragment, type ReactNode, useState } from 'react'
import type { DomainList, FeedActivity, FeedLink, FeedResponse, FoldedLinks } from '../shared/api.ts'
import { Face } from './Face.tsx'
import { accountName, hostOf, withoutScheme } from './links.ts'
import { AccountName, Domain } from './names.tsx'
import { SaveButton, SavedNote, type Saving } from './SaveButton.tsx'
import { linkToSave } from './SignIn.tsx'
import { READING_POLL_MS, TITLES_POLL_MS, usePages } from './usePages.ts'

const ACCOUNTS_SHOWN = 3

export const pollFeed = (page: FeedResponse) => (page.titlesPending ? TITLES_POLL_MS : page.reading ? READING_POLL_MS : null)

/** What every link in a list needs. */
interface Shown {
  saving: Saving
  /** Which list a domain opens, or null when every link is from the page's own domain. */
  list: DomainList | null
}

interface FeedProps extends Shown {
  feed: ReturnType<typeof usePages<FeedResponse>>
  /** Everything is from the account the page is about, so its name and face are left out. */
  isOneAccount?: boolean
  empty: ReactNode
}

/** Links under the day they were last saved or posted, with who did it and what they said. */
export function Feed({ feed: { pages, hasMore, message, showMore }, isOneAccount = false, empty, ...shown }: FeedProps) {
  const links = pages?.flatMap((page) => page.links)
  const reading = pages?.[0]?.reading
  const Links = isOneAccount ? OneAccountsLinks : Entries
  return (
    <div className={isOneAccount ? 'feed plain' : 'feed'}>
      {message && <p role="status">{message}</p>}
      {!links && !message && <p role="status">Loading…</p>}
      {reading && (
        <p className="reading" role="status">
          {reading.total > 0 ? `Reading the accounts you follow: ${reading.done} of ${reading.total}` : 'Finding the accounts you follow…'}
        </p>
      )}
      {links?.length === 0 && !reading && <p>{empty}</p>}
      {links && byDate(links).map(([date, theirs]) => (
        <section key={date}>
          <h2>{date}</h2>
          <Links links={theirs} {...shown} />
        </section>
      ))}
      {hasMore && <button className="pill more" onClick={showMore}>Show more</button>}
    </div>
  )
}

/** Picks out the link someone pressed Save on before they signed in. */
function ifWanted(url: string) {
  return url === linkToSave ? { 'aria-current': true, ref: bringIntoView } : {}
}

function bringIntoView(row: HTMLElement | null) {
  row?.scrollIntoView({ block: 'center' })
}

function Entries({ links, ...shown }: { links: FeedLink[] } & Shown) {
  return (
    <ul>
      {inRuns(links).map((run) => {
        const [link] = run
        if (run.length > 1) return <Run key={link!.url} links={run} {...shown} />
        return (
          <Fragment key={link!.url}>
            <Entry link={link!} {...shown} />
            {link!.more && <Fold more={link!.more} {...shown} />}
          </Fragment>
        )
      })}
    </ul>
  )
}

/** Puts links in a row from one account together, so that its name and face show once. */
function inRuns(links: FeedLink[]): FeedLink[][] {
  const runs: FeedLink[][] = []
  let last: string | null = null
  for (const link of links) {
    const did = link.activity[0]!.did
    const only = link.activity.every((each) => each.did === did) ? did : null
    if (only && only === last) runs.at(-1)!.push(link)
    else runs.push([link])
    last = only
  }
  return runs
}

function Entry({ link, ...shown }: { link: FeedLink } & Shown) {
  const { activity } = link
  const accounts = [...Map.groupBy(activity, ({ did }) => did).values()]
  return (
    <li className="entry" {...ifWanted(link.url)}>
      <span className="stack">
        {accounts.slice(0, ACCOUNTS_SHOWN).map(([first]) => <Face key={first!.did} account={first!} className={first!.relation} />)}
      </span>
      <div className="words">
        <p className="did"><WhoDidWhat accounts={accounts} />, <When at={activity[0]!.at} several={accounts.length > 1} /></p>
        <Details link={link} isShared={accounts.length > 1} {...shown} />
      </div>
      <SaveButton link={link} saving={shown.saving} />
    </li>
  )
}

function Run({ links, ...shown }: { links: FeedLink[] } & Shown) {
  const account = links[0]!.activity[0]!
  return (
    <li className="entry run">
      <span className="stack"><Face account={account} className={account.relation} /></span>
      <div className="words">
        <p className="did"><AccountName account={account} /></p>
        <OneAccountsLinks links={links} {...shown} />
      </div>
    </li>
  )
}

/** Links from an account already named above them. */
function OneAccountsLinks({ links, ...shown }: { links: FeedLink[] } & Shown) {
  return (
    <ul>
      {links.map((link) => (
        <Fragment key={link.url}>
          <li {...ifWanted(link.url)}>
            <div className="words">
              <Details link={link} {...shown}><Did activity={link.activity} /> <When at={link.activity[0]!.at} /></Details>
            </div>
            <SaveButton link={link} saving={shown.saving} />
          </li>
          {link.more && <Fold more={link.more} {...shown} />}
        </Fragment>
      ))}
    </ul>
  )
}

/** The link and what was said about it. `children` goes beside the domain. */
function Details({ link: { url, pageTitle, activity }, saving, list, isShared = false, children }: { link: FeedLink; isShared?: boolean; children?: ReactNode } & Shown) {
  const domain = hostOf(url)
  return (
    <>
      <a className={`title ${isShared ? 'large' : 'medium'}`} href={url}>{pageTitle ?? withoutScheme(url)}</a>
      <p><Domain domain={domain} list={list} /> {children}</p>
      {activity.map((each) => each.comment && (
        <blockquote key={`${each.kind} ${each.did}`}>
          {isShared && <AccountName account={each} />}
          <p>{each.comment}</p>
        </blockquote>
      ))}
      <SavedNote url={url} saving={saving} />
      {saving.failed?.url === url && <p role="alert">{saving.failed.message}</p>}
    </>
  )
}

/** "@one and @two saved, @three posted this, plus 2 more" */
function WhoDidWhat({ accounts }: { accounts: FeedActivity[][] }) {
  const shown = accounts.slice(0, ACCOUNTS_SHOWN)
  const others = accounts.length - shown.length
  const onlySaved = shown.filter((theirs) => theirs.every(({ kind }) => kind === 'save'))
  const posted = shown.filter((theirs) => !onlySaved.includes(theirs))
  const names = onlySaved.map(([first], i) => (
    <Fragment key={first!.did}>
      {i > 0 && (i === onlySaved.length - 1 ? ' and ' : ', ')}
      <AccountName account={first!} />
    </Fragment>
  ))
  const phrases: ReactNode[] = [
    ...(names.length > 0 ? [<>{names} saved</>] : []),
    ...posted.map((theirs) => <><AccountName account={theirs[0]!} /> <Did activity={theirs} /></>),
  ]
  return (
    <>
      {phrases.map((phrase, i) => <Fragment key={i}>{i > 0 && ', '}{phrase}</Fragment>)}
      {' this'}{others > 0 && `, plus ${others} more`}
    </>
  )
}

/** What one account did with a link. "Posted" opens the Bluesky post. */
function Did({ activity }: { activity: FeedActivity[] }) {
  const post = activity.find(({ kind }) => kind === 'share')
  if (!post) return 'saved'
  return <>{activity.length > 1 && 'saved and '}<a className="text" href={post.postUrl!}>posted</a></>
}

function When({ at, several = false }: { at: string; several?: boolean }) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60_000))
  const time = new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const text = nameOfDate(at) !== 'Today' ? `at ${time}` : minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`
  return <time dateTime={at}>{several && 'latest '}{text}</time>
}

/** "12 more from @one", which opens them in place. */
function Fold({ more, ...shown }: { more: FoldedLinks } & Shown) {
  const [open, setOpen] = useState(false)
  return (
    <li className="fold">
      <button className="pill" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide ' : ''}{more.count} more from {accountName(more)}
      </button>
      {open && <Folded more={more} {...shown} />}
    </li>
  )
}

function Folded({ more: { did, after }, ...shown }: { more: FoldedLinks } & Shown) {
  const { pages, message, hasMore, showMore } = usePages<FeedResponse>(`/api/feed/more?${new URLSearchParams({ account: did, after })}`, pollFeed)
  return (
    <>
      {message && <p role="status">{message}</p>}
      {!pages && !message && <p role="status">Loading…</p>}
      {pages && <OneAccountsLinks links={pages.flatMap((page) => page.links)} {...shown} />}
      {hasMore && <button className="pill more" onClick={showMore}>Show more</button>}
    </>
  )
}

/** Links under the date of their newest activity, in the viewer's time zone. */
function byDate(links: FeedLink[]): [string, FeedLink[]][] {
  return [...Map.groupBy(links, ({ activity }) => nameOfDate(activity[0]!.at))]
}

function nameOfDate(time: string): string {
  const date = new Date(time)
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  if (date.toDateString() === new Date().toDateString()) return 'Today'
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday'
  return date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
}
