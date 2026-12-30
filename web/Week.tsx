import type { CSSProperties } from 'react'
import type { PopularSaver } from '../shared/api.ts'
import { BLOCKS_PER_DAY, byDay } from './days.ts'

/** A column for each day, with a block for each save. `fresh` is for a save of yours just made. */
export function Week({ savers, windowDays, fresh = false }: { savers: PopularSaver[]; windowDays: number; fresh?: boolean }) {
  return byDay(savers, windowDays, BLOCKS_PER_DAY).map((day, i) => (
    <span className="column" key={i} style={{ '--age': windowDays - i } as CSSProperties}>
      {day.savers.map(({ did, relation }) => <span key={did} className={`block ${relation}${fresh && relation === 'you' ? ' fresh' : ''}`} />)}
      {day.hidden > 0 && <span className="hidden">+{day.hidden}</span>}
    </span>
  ))
}
