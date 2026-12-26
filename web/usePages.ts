import { useCallback, useEffect, useState } from 'react'
import { ApiError, call, messageOf } from './api.ts'
import { REBUILD_POLL_MS } from './usePopular.ts'

interface Paged {
  cursor: string | null
}

/**
 * Loads a list a page at a time. `reload` after a change; `showMore` adds a page. `pollAfter`
 * says how long to wait before asking again, or null if a page is complete.
 */
export function usePages<T extends Paged>(path: string, pollAfter: (page: T) => number | null) {
  const [loaded, setLoaded] = useState<T[] | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [count, setCount] = useState(1)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      try {
        const pages: T[] = []
        while (pages.length < count) {
          const cursor = pages.at(-1)?.cursor
          if (cursor === null) break
          const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''
          pages.push(await call<T>('GET', path + query, undefined, abort.signal))
        }
        setLoaded(pages)
        setMessage(null)
        const waits = pages.map(pollAfter).filter((wait) => wait !== null)
        if (waits.length > 0) timer = setTimeout(load, Math.min(...waits))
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
  }, [path, pollAfter, count, version])

  return {
    pages: loaded,
    hasMore: loaded?.at(-1)?.cursor != null,
    message,
    reload: useCallback(() => setVersion((v) => v + 1), []),
    showMore: useCallback(() => setCount((c) => c + 1), []),
  }
}
