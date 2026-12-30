import { useState } from 'react'
import type { DomainList, DomainResponse, FeedResponse, Me, SavesResponse } from '../shared/api.ts'
import { Feed, pollFeed } from './Feed.tsx'
import { domainPath, tagPath } from './names.tsx'
import { useSaving } from './SaveButton.tsx'
import { SaveEditor } from './SaveEditor.tsx'
import { SaveRows } from './SaveRows.tsx'
import { pollSaves } from './SavesPage.tsx'
import type { SignInReason } from './SignIn.tsx'
import { TopLinks } from './TopLinks.tsx'
import { READING_POLL_MS, useGet, usePages } from './usePages.ts'

const LISTS: Record<DomainList, { name: string; who: string }> = {
  everyone: { name: 'Everyone', who: 'other' },
  friends: { name: 'Friends', who: 'followed' },
  you: { name: 'You', who: 'you' },
}

const pollCounts = ({ reading }: DomainResponse) => (reading ? READING_POLL_MS : null)

interface DomainPageProps {
  /** Still encoded as it was in this page's address. */
  domain: string
  me: Me | null
  onSignIn: (reason: SignInReason) => void
}

export function DomainPage({ domain, me, onSignIn }: DomainPageProps) {
  const asked = new URLSearchParams(location.search).get('list') ?? 'everyone'
  const { data, message, reload } = useGet<DomainResponse>(`/api/domains/${domain}?list=${encodeURIComponent(asked)}`, pollCounts)
  // Keep the list that opened first, even if the counts change.
  const [open, setOpen] = useState<DomainList | null>(null)
  if (data && !open) setOpen(data.open)
  if (!data || !open) return <main><p role="status">{message ?? 'Loading…'}</p></main>
  return (
    <main>
      <header className="subject">
        <div>
          <h1>{data.domain}</h1>
          {data.lists.length === 1 && <p>Links from this site that people saved.</p>}
        </div>
        <a className="pill" href={`https://${data.domain}`}>Open site</a>
      </header>
      {data.lists.length > 1 && (
        <nav className="switch" aria-label="Whose links">
          {data.lists.map(({ list, count }) => {
            const label = <><span className={`block ${LISTS[list].who}`} />{LISTS[list].name} <small>{count.toLocaleString()}</small></>
            if (count === 0 && list !== open) return <span key={list}>{label}</span>
            return <a key={list} href={domainPath(data.domain, list)} aria-current={list === open ? 'page' : undefined}>{label}</a>
          })}
        </nav>
      )}
      <div className={open === 'you' ? 'columns saves' : 'columns'}>
        {open === 'you' ? <YourSaves domain={data.domain} me={me} onChanged={reload} /> : <Links domain={data.domain} list={open} me={me} onChanged={reload} onSignIn={onSignIn} />}
        <TopLinks from="everyone" title="Popular this week" />
      </div>
    </main>
  )
}

interface ListProps {
  domain: string
  me: Me | null
  /** Gets the counts again. */
  onChanged: () => Promise<void>
}

function Links({ domain, list, me, onChanged, onSignIn }: ListProps & { list: 'everyone' | 'friends' } & Pick<DomainPageProps, 'onSignIn'>) {
  const feed = usePages<FeedResponse>(`/api/domains/${domain}/links?list=${list}`, pollFeed)
  // The links stay as they are, since a new save would move its link to the top, away from the pointer.
  const saving = useSaving(me, onChanged, onSignIn)
  return (
    <div>
      <Feed feed={feed} saving={saving} list={null} empty="No links from this site." />
      <SaveEditor saving={saving} />
    </div>
  )
}

function YourSaves({ domain, me, onChanged }: ListProps) {
  const { pages, hasMore, message, reload, showMore } = usePages<SavesResponse>(`/api/saves?domain=${domain}`, pollSaves)
  const saving = useSaving(me, async () => {
    await Promise.all([reload(), onChanged()])
  })
  const saves = pages?.flatMap((page) => page.saves)
  return (
    <div>
      {message && <p role="status">{message}</p>}
      {!saves && !message && <p role="status">Loading…</p>}
      {saves?.length === 0 && <p role="status">You have no saves from this site.</p>}
      {saves && <SaveRows saves={saves} saving={saving} list={null} onPickTag={(tag) => location.assign(tagPath(tag))} />}
      {hasMore && <button className="pill more" onClick={showMore}>Show more</button>}
      <SaveEditor saving={saving} />
    </div>
  )
}
