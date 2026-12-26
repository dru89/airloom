import { useCallback, useEffect, useState } from 'react'
import type { OwnSave, SavesResponse } from '../shared/api.ts'
import { ApiError, call, messageOf } from './api.ts'
import { REBUILD_POLL_MS, TITLES_POLL_MS } from './usePopular.ts'

/** The viewer's saves. `reload` after a change; `showMore` adds a page. */
export function useSaves() {
  const [saves, setSaves] = useState<OwnSave[] | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [pages, setPages] = useState(1)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      try {
        const loaded: OwnSave[] = []
        let cursor: string | null = null
        let titlesPending = false
        for (let page = 0; page < pages && (page === 0 || cursor); page++) {
          const query: string = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''
          const response: SavesResponse = await call('GET', `/api/saves${query}`, undefined, abort.signal)
          loaded.push(...response.saves)
          cursor = response.cursor
          titlesPending ||= response.titlesPending
        }
        setSaves(loaded)
        setHasMore(cursor !== null)
        setMessage(null)
        if (titlesPending) timer = setTimeout(load, TITLES_POLL_MS)
      } catch (err) {
        if (abort.signal.aborted) return
        setMessage(messageOf(err))
        if (err instanceof ApiError && err.code === 'index_not_ready') timer = setTimeout(load, REBUILD_POLL_MS)
      }
    }
    void load()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [pages, version])

  return {
    saves,
    hasMore,
    message,
    reload: useCallback(() => setVersion((v) => v + 1), []),
    showMore: useCallback(() => setPages((p) => p + 1), []),
  }
}
