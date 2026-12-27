import { useState } from 'react'
import type { DomainList, DomainResponse, FeedResponse, SavesResponse } from '../shared/api.ts'
import { eachAccount, LinkList, pollFeed, savedBy } from './LinkList.tsx'
import { domainPath } from './names.tsx'
import { pollSaves, SaveList } from './SavesPage.tsx'
import { READING_POLL_MS, useGet, usePages } from './usePages.ts'

const LISTS: Record<DomainList, { name: string; about: string }> = {
  everyone: { name: 'Everyone', about: 'Links from this site that anyone saved.' },
  friends: { name: 'Friends', about: 'Links from this site that accounts you follow saved or posted.' },
  you: { name: 'You', about: 'Your saves from this site.' },
}

const pollCounts = ({ reading }: DomainResponse) => (reading ? READING_POLL_MS : null)

/** `domain` is still encoded as it was in this page's address. */
export function DomainPage({ domain, canWrite }: { domain: string; canWrite: boolean }) {
  const asked = new URLSearchParams(location.search).get('list') ?? 'everyone'
  const { data, message, reload } = useGet<DomainResponse>(`/api/domains/${domain}?list=${encodeURIComponent(asked)}`, pollCounts)
  // Keep the list that opened first, even if the counts change.
  const [open, setOpen] = useState<DomainList | null>(null)
  if (data && !open) setOpen(data.open)
  if (!data || !open) return <p role="status">{message ?? 'Loading…'}</p>
  return (
    <>
      <header>
        <h1>{data.domain}</h1>
        <p>{LISTS[open].about}</p>
      </header>
      {data.lists.length > 1 && (
        <nav className="switch" aria-label="Whose links">
          {data.lists.map(({ list, count }) => {
            const label = <>{LISTS[list].name} <span>{count.toLocaleString()}</span></>
            if (count === 0 && list !== open) return <span key={list}>{label}</span>
            return <a key={list} href={domainPath(data.domain, list)} aria-current={list === open ? 'page' : undefined}>{label}</a>
          })}
        </nav>
      )}
      {open === 'you' ? (
        <YourSaves domain={data.domain} canWrite={canWrite} onChanged={reload} />
      ) : (
        <Links domain={data.domain} list={open} />
      )}
    </>
  )
}

function Links({ domain, list }: { domain: string; list: 'everyone' | 'friends' }) {
  const feed = usePages<FeedResponse>(`/api/domains/${domain}/links?list=${list}`, pollFeed)
  return <LinkList feed={feed} list={null} who={list === 'friends' ? eachAccount : savedBy} empty="No links from this site." />
}

function YourSaves({ domain, canWrite, onChanged }: { domain: string; canWrite: boolean; onChanged: () => void }) {
  const saves = usePages<SavesResponse>(`/api/saves?domain=${domain}`, pollSaves)
  function changed() {
    saves.reload()
    onChanged()
  }
  return <SaveList saves={saves} canWrite={canWrite} onChanged={changed} list={null} empty="You have no saves from this site." />
}
