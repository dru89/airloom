import { type CSSProperties, useState } from 'react'
import type { PopularLink, PopularSaver } from '../shared/api.ts'
import { Face } from './Face.tsx'
import { accountName, hostOf, withoutScheme } from './links.ts'
import { accountPath, domainPath } from './names.tsx'
import { SaveButton, SavedNote, type Saving } from './SaveButton.tsx'
import { BLOCKS_PER_DAY, byDay } from './days.ts'

const SAVERS_SHOWN = 8
const NEAREST_FIRST = { you: 0, followed: 1, other: 2 }

interface LinkPanelProps {
  link: PopularLink
  windowDays: number
  saving: Saving
}

/** The selected link, beside the list on a wide screen. */
export function LinkPanel({ link, windowDays, saving }: LinkPanelProps) {
  const domain = hostOf(link.url)
  return (
    <aside className="panel" aria-label="Selected link">
      <a className="domain" href={domainPath(domain, 'everyone')}>{domain}</a>
      <h2>{link.pageTitle ?? withoutScheme(link.url)}</h2>
      <LinkDetail link={link} windowDays={windowDays} saving={saving} />
      <div className="actions">
        <SaveButton link={link} saving={saving} />
        <a className="pill open-link" href={link.url}>Open link</a>
      </div>
    </aside>
  )
}

/** What the page says about itself, then who saved it, when, and what they said. */
export function LinkDetail({ link, windowDays, saving }: LinkPanelProps) {
  const [all, setAll] = useState(false)
  /** The saver under the pointer, picked out in both the chart and the list. */
  const [active, setActive] = useState<string | null>(null)
  const people = link.savers.toSorted((a, b) => NEAREST_FIRST[a.relation] - NEAREST_FIRST[b.relation])
  const fresh = saving.isFresh(link.url)
  const activeClass = (did: string) => (did === active ? ' active' : '')
  return (
    <div className="detail">
      {link.pageDescription && <p className="about">{link.pageDescription}</p>}
      <SavedNote url={link.url} saving={saving} />
      {/* The list below says the same, so the chart is only for pointers. */}
      <div className={`chart${active ? ' picking' : ''}`} aria-hidden="true" onPointerLeave={() => setActive(null)}>
        {byDay(link.savers, windowDays, BLOCKS_PER_DAY).map((day, i) => (
          <div key={i} style={{ '--age': windowDays - i } as CSSProperties}>
            <span className="day">{day.name}</span>
            {day.savers.map((saver) => (
              <span
                key={saver.did}
                className={`saver ${saver.relation}${activeClass(saver.did)}`}
                title={accountName(saver)}
                onPointerEnter={() => setActive(saver.did)}
                onClick={() => {
                  setActive(saver.did)
                  if (people.indexOf(saver) >= SAVERS_SHOWN) setAll(true)
                }}
              >
                <span className={`block${saver.relation === 'you' && fresh ? ' fresh' : ''}`} />
              </span>
            ))}
            {day.hidden > 0 && <span className="hidden">+{day.hidden}</span>}
          </div>
        ))}
      </div>
      <ul className="people" onPointerLeave={() => setActive(null)}>
        {people.slice(0, all ? undefined : SAVERS_SHOWN).map((saver) => (
          <li key={saver.did} className={`${saver.relation}${activeClass(saver.did)}`} onPointerEnter={() => setActive(saver.did)}>
            <a className="name" href={saver.relation === 'you' ? '/saves' : accountPath(saver)}>
              <Face account={saver} />
              {saver.relation === 'you' ? 'You' : accountName(saver)}
            </a>
            <time dateTime={saver.savedAt}>{savedTime(saver)}</time>
            {saver.comment && <p>{saver.comment}</p>}
          </li>
        ))}
      </ul>
      {people.length > SAVERS_SHOWN && !all && (
        <button className="text" onClick={() => setAll(true)}>Show all {people.length}</button>
      )}
    </div>
  )
}

function savedTime({ savedAt }: PopularSaver): string {
  return new Date(savedAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })
}
