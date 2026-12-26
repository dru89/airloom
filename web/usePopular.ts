import { useEffect, useState } from 'react'
import type { PopularResponse } from '../shared/api.ts'
import { ApiError, call, messageOf } from './api.ts'

export type PopularState =
  | { status: 'loading' }
  | { status: 'not-ready' | 'failed'; message: string }
  | { status: 'ready'; data: PopularResponse }

export const TITLES_POLL_MS = 1_500
export const REBUILD_POLL_MS = 5_000

/** Loads Popular, and asks again while page titles or the index itself are on their way. */
export function usePopular(): PopularState {
  const [state, setState] = useState<PopularState>({ status: 'loading' })
  useEffect(() => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      try {
        const data = await call<PopularResponse>('GET', '/api/popular', undefined, abort.signal)
        setState({ status: 'ready', data })
        if (data.titlesPending) timer = setTimeout(load, TITLES_POLL_MS)
      } catch (err) {
        if (abort.signal.aborted) return
        const notReady = err instanceof ApiError && err.code === 'index_not_ready'
        setState({ status: notReady ? 'not-ready' : 'failed', message: messageOf(err) })
        if (notReady) timer = setTimeout(load, REBUILD_POLL_MS)
      }
    }
    void load()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [])
  return state
}
