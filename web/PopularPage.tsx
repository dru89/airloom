import type { PopularResponse } from '../shared/api.ts'
import { Loom } from './Loom.tsx'
import { TITLES_POLL_MS, useGet } from './usePages.ts'

const pollAfter = ({ titlesPending }: PopularResponse) => (titlesPending ? TITLES_POLL_MS : null)

export function PopularPage() {
  const { data, message } = useGet<PopularResponse>('/api/popular', pollAfter)
  return (
    <>
      <header>
        <h1>Popular this week</h1>
        <p>Links saved by two or more accounts. Recent saves count for more.</p>
      </header>
      {message && <p role="status">{message}</p>}
      {!data && !message && <p role="status">Loading…</p>}
      {data &&
        (data.links.length > 0 ? (
          <Loom links={data.links} windowDays={data.windowDays} />
        ) : (
          <p>No link has been saved by two accounts this week.</p>
        ))}
    </>
  )
}
