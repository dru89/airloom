import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, call, messageOf } from './api.ts'

export const TITLES_POLL_MS = 1_500
export const READING_POLL_MS = 3_000
const REBUILD_POLL_MS = 5_000

/**
 * Loads something, and again after `reload`. `pollAfter` says how long to wait before asking
 * again, or null if what came back is complete. Something `given` is shown without asking at all.
 */
function usePolled<T>(load: (signal: AbortSignal) => Promise<T>, pollAfter: (data: T) => number | null, given: T | null = null) {
  const [data, setData] = useState(given)
  const isGiven = useRef(given !== null)
  const [message, setMessage] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  const waiting = useRef<(() => void)[]>([])

  useEffect(() => {
    if (isGiven.current) {
      isGiven.current = false
      return
    }
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const run = async () => {
      try {
        const latest = await load(abort.signal)
        setData(latest)
        setMessage(null)
        for (const done of waiting.current.splice(0)) done()
        const wait = pollAfter(latest)
        if (wait !== null) timer = setTimeout(run, wait)
      } catch (err) {
        if (abort.signal.aborted) return
        setMessage(messageOf(err))
        for (const done of waiting.current.splice(0)) done()
        if (err instanceof ApiError && err.code === 'index_not_ready') timer = setTimeout(run, REBUILD_POLL_MS)
      }
    }
    void run()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [load, pollAfter, version])

  /** Settles once the answer is in, whether or not it worked. */
  const reload = useCallback(
    () =>
      new Promise<void>((resolve) => {
        waiting.current.push(resolve)
        setVersion((v) => v + 1)
      }),
    [],
  )
  return { data, message, reload }
}

export function useGet<T>(path: string, pollAfter: (data: T) => number | null, given?: T | null) {
  return usePolled(useCallback((signal: AbortSignal) => call<T>('GET', path, undefined, signal), [path]), pollAfter, given)
}

/** Loads a list a page at a time. `reload` after a change; `showMore` adds a page. */
export function usePages<T extends { cursor: string | null }>(path: string, pollAfter: (page: T) => number | null) {
  const [count, setCount] = useState(1)
  const load = useCallback(
    async (signal: AbortSignal) => {
      const pages: T[] = []
      while (pages.length < count) {
        const cursor = pages.at(-1)?.cursor
        if (cursor === null) break
        const query = cursor ? `${path.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(cursor)}` : ''
        pages.push(await call<T>('GET', path + query, undefined, signal))
      }
      return pages
    },
    [path, count],
  )
  const pollPages = useCallback(
    (pages: T[]) => {
      const waits = pages.map(pollAfter).filter((wait) => wait !== null)
      return waits.length > 0 ? Math.min(...waits) : null
    },
    [pollAfter],
  )
  const { data: pages, message, reload } = usePolled(load, pollPages)
  return {
    pages,
    hasMore: pages?.at(-1)?.cursor != null,
    message,
    reload,
    showMore: useCallback(() => setCount((c) => c + 1), []),
  }
}
