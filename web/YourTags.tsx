import { useState } from 'react'
import type { TagsResponse } from '../shared/api.ts'

const TAGS_SHOWN = 12
/** The most blocks a tag gets. The number beside them says the rest. */
const BLOCKS_SHOWN = 12

interface YourTagsProps {
  tags: TagsResponse['tags']
  picked: string | null
  onPick: (tag: string | null) => void
}

/** The viewer's tags, with a block for each save. Pressing one narrows the list to it, and again shows everything. */
export function YourTags({ tags, picked, onPick }: YourTagsProps) {
  const [showAll, setShowAll] = useState(false)
  if (tags.length === 0) return null
  const shown = tags.filter(({ name }, i) => showAll || i < TAGS_SHOWN || name === picked)
  const hidden = tags.length - shown.length
  return (
    <aside className="panel your-tags">
      <h2>Your tags</h2>
      <ul className={showAll ? 'all' : undefined}>
        {shown.map(({ name, count }) => (
          <li key={name}>
            <button aria-pressed={name === picked} aria-label={`${name}, ${count} ${count === 1 ? 'save' : 'saves'}`} onClick={() => onPick(name === picked ? null : name)}>
              <span className="tag-name">{name}</span>
              <span className="tally you">{Array.from({ length: Math.min(count, BLOCKS_SHOWN) }, (_, i) => <span key={i} className="block" />)}</span>
              <span className="count">{count.toLocaleString()}</span>
            </button>
          </li>
        ))}
      </ul>
      {(hidden > 0 || showAll) && <button className="text" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer' : `Show ${hidden} more`}</button>}
    </aside>
  )
}
