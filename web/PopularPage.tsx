import { Loom } from './Loom.tsx'
import { usePopular } from './usePopular.ts'

export function PopularPage() {
  const state = usePopular()
  return (
    <main>
      <header>
        <span className="brand">Airloom</span>
        <h1>Popular this week</h1>
        <p>Links saved by two or more accounts. Recent saves count for more.</p>
      </header>
      {state.status === 'loading' && <p role="status">Loading…</p>}
      {(state.status === 'not-ready' || state.status === 'failed') && <p role="status">{state.message}</p>}
      {state.status === 'ready' &&
        (state.data.links.length > 0 ? (
          <Loom links={state.data.links} windowDays={state.data.windowDays} />
        ) : (
          <p>No link has been saved by two accounts this week.</p>
        ))}
    </main>
  )
}
