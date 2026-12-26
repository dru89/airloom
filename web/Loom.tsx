import { useId, useState } from 'react'
import type { PopularLink, PopularSaver } from '../shared/api.ts'

const DAY_MS = 24 * 3_600_000
const NAMES_SHOWN = 2

/** Where a time falls across the loom: 0% is the start of the window, 100% is now. */
type Place = (time: string | Date) => number

/** Each link is a thread across the window, with a dot for each account that saved it. */
export function Loom({ links, windowDays }: { links: PopularLink[]; windowDays: number }) {
  const now = Date.now()
  const place: Place = (time) => {
    const age = (now - new Date(time).getTime()) / (windowDays * DAY_MS)
    return Math.min(1, Math.max(0, 1 - age)) * 100
  }
  return (
    <div className="loom">
      <div className="row days" aria-hidden="true">
        <div className="track">
          {midnights(now, windowDays)
            .map((day) => ({ day, left: place(day) }))
            .filter(({ left }) => left > 0 && left < 93) // a later label would run off the edge
            .map(({ day, left }) => (
              <span key={day.getTime()} style={{ left: `${left}%` }}>
                {day.toLocaleDateString([], { weekday: 'short' })}
              </span>
            ))}
        </div>
      </div>
      <ol>
        {links.map((link) => <Thread key={link.url} link={link} place={place} />)}
      </ol>
    </div>
  )
}

/** One link. Its thread opens to show every account that saved it. */
function Thread({ link, place }: { link: PopularLink; place: Place }) {
  const [open, setOpen] = useState(false)
  const saversId = useId()
  const { savers } = link
  const others = savers.length - NAMES_SHOWN
  const first = place(savers.at(-1)!.savedAt)
  const last = place(savers[0]!.savedAt)
  return (
    <li className={open ? 'open' : undefined}>
      <div className="row">
        <div className="link">
          <a href={link.url}>
            <strong>{link.pageTitle ?? withoutScheme(link.url)}</strong> <span>{new URL(link.url).hostname.replace(/^www\./, '')}</span>
          </a>
          <p>
            {savers.slice(0, NAMES_SHOWN).map(accountName).join(', ')}
            {others > 0 && ` and ${others} more`}
          </p>
        </div>
        <button
          className="track"
          aria-expanded={open}
          aria-controls={saversId}
          aria-label={`Saved by ${savers.length} accounts, most recently ${savedTime(savers[0]!)}`}
          onClick={() => setOpen(!open)}
        >
          <span className="line" style={{ left: `${first}%`, right: `${100 - last}%` }} />
          {savers.map((saver) => <Dot key={saver.did} left={place(saver.savedAt)} />)}
        </button>
      </div>
      <ul id={saversId} hidden={!open}>
        {open &&
          savers.map((saver) => (
            <li className="row" key={saver.did}>
              <div className="saver">
                <span>{accountName(saver)}</span> <time dateTime={saver.savedAt}>{savedTime(saver)}</time>
              </div>
              <div className="track" aria-hidden="true">
                <Dot left={place(saver.savedAt)} />
              </div>
            </li>
          ))}
      </ul>
    </li>
  )
}

function Dot({ left }: { left: number }) {
  return <span className="dot" style={{ left: `${left}%` }} />
}

/** The start of each day in the window, in the viewer's time zone. */
function midnights(now: number, days: number): Date[] {
  return Array.from({ length: days }, (_, daysAgo) => {
    const day = new Date(now)
    day.setHours(0, 0, 0, 0)
    day.setDate(day.getDate() - daysAgo)
    return day
  })
}

function accountName({ handle, did }: PopularSaver): string {
  return handle ? `@${handle}` : `${did.slice(0, 16)}…`
}

function savedTime({ savedAt }: PopularSaver): string {
  return new Date(savedAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })
}

function withoutScheme(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')
}
