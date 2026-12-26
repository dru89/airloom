import { useEffect, useState } from 'react'
import type { ErrorResponse, PopularResponse } from '../shared/api.ts'

export type PopularState =
  | { status: 'loading' }
  | { status: 'not-ready' | 'failed'; message: string }
  | { status: 'ready'; data: PopularResponse }

const TITLES_POLL_MS = 1_500
const REBUILD_POLL_MS = 5_000

/** Loads Popular, and asks again while page titles or the index itself are on their way. */
export function usePopular(): PopularState {
  const [state, setState] = useState<PopularState>({ status: 'loading' })
  useEffect(() => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      try {
        const response = await fetch('/api/popular', { signal: abort.signal })
        if (response.status === 503) {
          const { message } = (await response.json()) as ErrorResponse
          setState({ status: 'not-ready', message })
          timer = setTimeout(load, REBUILD_POLL_MS)
          return
        }
        if (!response.ok) throw new Error(String(response.status))
        const data = (await response.json()) as PopularResponse
        setState({ status: 'ready', data })
        if (data.titlesPending) timer = setTimeout(load, TITLES_POLL_MS)
      } catch {
        if (abort.signal.aborted) return
        setState({ status: 'failed', message: 'Could not reach Airloom. Check that npm start is running, then reload.' })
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
