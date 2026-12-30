import type { FeedResponse, Me } from '../shared/api.ts'
import { Feed, pollFeed } from './Feed.tsx'
import { useSaving } from './SaveButton.tsx'
import { SaveEditor } from './SaveEditor.tsx'
import { TopLinks } from './TopLinks.tsx'
import { usePages } from './usePages.ts'

export function FriendsPage({ me }: { me: Me }) {
  const feed = usePages<FeedResponse>('/api/feed', pollFeed)
  const saving = useSaving(me, feed.reload)
  return (
    <main>
      <h1>From people you follow</h1>
      <div className="columns">
        <Feed
          feed={feed}
          saving={saving}
          list="friends"
          empty={<>Nobody you follow on Bluesky has saved a link, or posted one in the last 30 days. <a className="text" href="/">See what’s popular</a> instead.</>}
        />
        {feed.pages?.some(({ links }) => links.length > 0) && <TopLinks from="friends" title="Popular with people you follow" />}
      </div>
      <SaveEditor saving={saving} />
    </main>
  )
}
