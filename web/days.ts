import type { PopularSaver } from '../shared/api.ts'

/** The tallest a day gets before the rest become a count. */
export const BLOCKS_PER_DAY = 12

const DAY_MS = 24 * 3_600_000
const NEAREST_LAST = { other: 0, followed: 1, you: 2 }

export interface Day {
  name: string
  /** In the order they stack: everyone else, then people you follow, then you on top. */
  savers: PopularSaver[]
  /** How many more there were than the cap. People you follow are the last to be left out. */
  hidden: number
}

/**
 * The savers sorted into days, in the viewer's time zone, ending today. A window of seven days
 * begins partway through an eighth, so there is one more day than `windowDays`. Each day holds
 * at most `cap` savers.
 */
export function byDay(savers: PopularSaver[], windowDays: number, cap: number, now = new Date()): Day[] {
  const today = startOfDay(now)
  const days = Array.from({ length: windowDays + 1 }, (_, i): Day => {
    const date = new Date(today)
    date.setDate(date.getDate() - (windowDays - i))
    return { name: i === windowDays ? 'Today' : date.toLocaleDateString([], { weekday: 'short' }), savers: [], hidden: 0 }
  })
  for (const saver of savers.toReversed()) {
    // Rounded, because days are 23 or 25 hours long when the clocks change.
    const daysAgo = Math.round((today.getTime() - startOfDay(new Date(saver.savedAt)).getTime()) / DAY_MS)
    days[Math.min(windowDays, Math.max(0, windowDays - daysAgo))]!.savers.push(saver)
  }
  return days.map(({ name, savers: all }) => {
    const shown = all.toSorted((a, b) => NEAREST_LAST[a.relation] - NEAREST_LAST[b.relation]).slice(-cap)
    return { name, savers: shown, hidden: all.length - shown.length }
  })
}

function startOfDay(time: Date): Date {
  const day = new Date(time)
  day.setHours(0, 0, 0, 0)
  return day
}
