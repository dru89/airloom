import { useState } from 'react'
import type { DomainList, OwnSave } from '../shared/api.ts'
import { hostOf, withoutScheme } from './links.ts'
import { Domain } from './names.tsx'
import type { Saving } from './SaveButton.tsx'

const TAGS_ON_A_SAVE = 5
const WEEK_MS = 7 * 24 * 3_600_000

interface SaveRowsProps {
  saves: OwnSave[]
  saving: Saving
  /** The key of a save made on this page just now. */
  justSaved?: string | null
  /** Which list a domain opens, or null when every save is from the page's own domain. */
  list: DomainList | null
  onPickTag: (tag: string) => void
}

/** The viewer's own saves, each with a way to edit it. */
export function SaveRows({ saves, justSaved = null, ...shown }: SaveRowsProps) {
  return byPeriod(saves).map(([period, theirs]) => (
    <section key={period}>
      <h2>{period}</h2>
      <ul>
        {theirs.map((save) => <Entry key={`${save.source}/${save.rkey}`} save={save} isNew={save.rkey === justSaved} {...shown} />)}
      </ul>
    </section>
  ))
}

function Entry({ save, saving, isNew, list, onPickTag }: { save: OwnSave; isNew: boolean } & Pick<SaveRowsProps, 'saving' | 'list' | 'onPickTag'>) {
  const { url, rkey, saverNote, saverDescription, source } = save
  const { canWrite, busy, failed, edit } = saving
  const title = save.saverTitle ?? save.pageTitle ?? withoutScheme(url)
  return (
    <li className="entry">
      <div className="words">
        <a className="title medium" href={url}>{title}</a>
        <p>
          <Domain domain={hostOf(url)} list={list} />{' '}
          <time dateTime={save.savedAt} title={new Date(save.savedAt).toLocaleString([], { dateStyle: 'full', timeStyle: 'short' })}>{shortDate(save.savedAt)}</time>
          {source === 'semble' && <>, <a className="text" href={`https://semble.so/url?${new URLSearchParams({ id: url })}`}>saved on Semble</a></>}
        </p>
        {saverDescription && <p className="about">{saverDescription}</p>}
        {saverNote && <blockquote><p>{saverNote}</p></blockquote>}
        <Tags tags={save.tags} onPick={onPickTag} />
        {isNew && !saverNote && save.tags.length === 0 && (
          <p className="saved-note" role="status">
            Saved. Anyone can see it. <button className="text" aria-haspopup="dialog" disabled={busy !== null} onClick={(event) => void edit(url, event.currentTarget, rkey)}>Add a note</button>
          </p>
        )}
        {failed?.url === url && <p role="alert">{failed.message}</p>}
      </div>
      {canWrite && source === 'community' && (
        <button className="pill" aria-haspopup="dialog" aria-label={`Edit ${title}`} disabled={busy !== null} onClick={(event) => void edit(url, event.currentTarget, rkey)}>Edit</button>
      )}
    </li>
  )
}

function Tags({ tags, onPick }: { tags: string[]; onPick: (tag: string) => void }) {
  const [showAll, setShowAll] = useState(false)
  if (tags.length === 0) return null
  // One tag alone is no longer than the button that would stand in for it.
  const shown = showAll || tags.length <= TAGS_ON_A_SAVE + 1 ? tags : tags.slice(0, TAGS_ON_A_SAVE)
  return (
    <ul className="on-save" aria-label="Tags">
      {shown.map((tag) => <li key={tag}><button onClick={() => onPick(tag)}>{tag}</button></li>)}
      {shown.length < tags.length && <li><button className="text" onClick={() => setShowAll(true)}>+{tags.length - shown.length} more</button></li>}
    </ul>
  )
}

/** Saves under today, the past week, and then each month. A day at a time would be mostly headings. */
function byPeriod(saves: OwnSave[]): [string, OwnSave[]][] {
  return [...Map.groupBy(saves, ({ savedAt }) => nameOfPeriod(new Date(savedAt)))]
}

function nameOfPeriod(date: Date): string {
  const now = new Date()
  if (date.toDateString() === now.toDateString()) return 'Today'
  if (now.getTime() - date.getTime() < WEEK_MS) return 'Past week'
  const isThisYear = date.getFullYear() === now.getFullYear()
  const month = date.toLocaleDateString([], { month: 'long', ...(!isThisYear && { year: 'numeric' }) })
  return isThisYear && date.getMonth() === now.getMonth() ? `Earlier in ${month}` : month
}

function shortDate(time: string): string {
  const date = new Date(time)
  if (date.toDateString() === new Date().toDateString()) return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
}
