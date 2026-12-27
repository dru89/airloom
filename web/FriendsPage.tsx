import type { FeedResponse } from '../shared/api.ts'
import { eachAccount, LinkList, pollFeed } from './LinkList.tsx'
import { usePages } from './usePages.ts'

export function FriendsPage() {
  const feed = usePages<FeedResponse>('/api/feed', pollFeed)
  return (
    <>
      <header>
        <h1>Friends</h1>
        <p>Links saved or posted by accounts you follow on Bluesky.</p>
      </header>
      <LinkList feed={feed} list="friends" who={eachAccount} empty="No links yet. They appear here when someone you follow saves or posts one." />
    </>
  )
}
