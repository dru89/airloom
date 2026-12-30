import { type SubmitEvent, useEffect, useState } from 'react'
import type { Me, NewSaveRequest, SavesResponse, TagsResponse } from '../shared/api.ts'
import { call, messageOf } from './api.ts'
import { tagPath } from './names.tsx'
import { useSaving } from './SaveButton.tsx'
import { SaveEditor } from './SaveEditor.tsx'
import { SaveRows } from './SaveRows.tsx'
import { TITLES_POLL_MS, useGet, usePages } from './usePages.ts'
import { YourTags } from './YourTags.tsx'

const TYPING_PAUSE_MS = 200

export const pollSaves = (page: SavesResponse) => (page.titlesPending ? TITLES_POLL_MS : null)
const never = () => null

export function SavesPage({ me, did }: { me: Me; did: string }) {
  const [tag, pickTag] = useTagInAddress()
  const [text, setText] = useState('')
  const settled = useSettled(text)
  const link = asLink(settled)
  const search = link ? '' : settled.trim()
  const query = new URLSearchParams(link ? { url: link } : { ...(tag !== null && { tag }), ...(search && { q: search }) })
  const { pages, hasMore, message, reload, showMore } = usePages<SavesResponse>(`/api/saves?${query}`, pollSaves)
  const tags = useGet<TagsResponse>('/api/tags', never)
  const saving = useSaving(me, async () => {
    await Promise.all([reload(), tags.reload()])
  })
  const [justSaved, setJustSaved] = useState<string | null>(null)
  const saves = pages?.flatMap((page) => page.saves)
  const canWrite = saving.canWrite ?? false

  function saved(rkey: string) {
    setJustSaved(rkey)
    setText('')
    if (tag !== null) pickTag(null)
    void reload()
  }

  return (
    <main>
      <h1>Your saves</h1>
      <SearchOrSave text={text} onType={setText} canWrite={canWrite} onSaved={saved} isSavedAlready={link !== null && Boolean(saves?.length)} />
      {!canWrite && (
        <p className="notice">
          Strandline can’t write to this account. To allow it, add <code>{did}</code> to <code>WRITE_ALLOWLIST</code> in <code>.env</code> and restart.
        </p>
      )}
      <div className="columns saves">
        {tags.data && <YourTags tags={tags.data.tags} picked={tag} onPick={pickTag} />}
        <div>
          {message && <p role="status">{message}</p>}
          {!saves && !message && <p role="status">Loading…</p>}
          {tag !== null && !link && (
            <p className="narrowed">Tagged <strong>{tag}</strong> <button className="text" onClick={() => pickTag(null)}>Show all saves</button></p>
          )}
          {saves?.length === 0 && <p role="status"><Nothing link={link} search={search} tag={tag} canWrite={canWrite} /></p>}
          {saves && <SaveRows saves={saves} saving={saving} justSaved={justSaved} list="you" onPickTag={pickTag} />}
          {hasMore && <button className="pill more" onClick={showMore}>Show more</button>}
        </div>
      </div>
      <SaveEditor saving={saving} />
    </main>
  )
}

interface SearchOrSaveProps {
  text: string
  onType: (text: string) => void
  canWrite: boolean
  onSaved: (rkey: string) => void
  isSavedAlready: boolean
}

/** One box: words search your saves, and a link can be saved. */
function SearchOrSave({ text, onType, canWrite, onSaved, isSavedAlready }: SearchOrSaveProps) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const link = canWrite ? asLink(text) : null

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!link || busy) return
    setBusy(true)
    setMessage(null)
    try {
      const { rkey } = await call<{ rkey: string }>('POST', '/api/saves', { url: link } satisfies NewSaveRequest)
      onSaved(rkey)
    } catch (err) {
      setMessage(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const label = canWrite ? 'Search your saves, or paste a link to save' : 'Search your saves'
  return (
    <form className="search" role="search" onSubmit={submit}>
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        autoCapitalize="none"
        autoComplete="off"
        spellCheck={false}
        value={text}
        readOnly={busy}
        onChange={(event) => {
          onType(event.target.value)
          setMessage(null)
        }}
      />
      {link && <button className="pill primary" disabled={busy}>{busy ? 'Saving…' : isSavedAlready ? 'Save again' : 'Save'}</button>}
      {message && <p role="alert">{message}</p>}
      {link && isSavedAlready && !message && <p role="status">You already saved this.</p>}
    </form>
  )
}

function Nothing({ link, search, tag, canWrite }: { link: string | null; search: string; tag: string | null; canWrite: boolean }) {
  if (link) return canWrite ? 'You haven’t saved this link yet.' : 'You haven’t saved this link.'
  if (search) return <>Nothing {tag !== null && 'with this tag '}matches “{search}”.</>
  if (tag !== null) return 'You have no saves with this tag.'
  return <>Nothing saved yet. {canWrite && 'Paste a link above, or '}<a className="text" href="/">{canWrite ? 'find one in Popular' : 'See what’s popular'}</a>.</>
}

/** The tag the list is narrowed to, kept in the address so that Back and bookmarks work. */
function useTagInAddress() {
  const [tag, setTag] = useState(tagInAddress)
  useEffect(() => {
    const read = () => setTag(tagInAddress())
    addEventListener('popstate', read)
    return () => removeEventListener('popstate', read)
  }, [])
  function pick(next: string | null) {
    history.pushState(null, '', next === null ? '/saves' : tagPath(next))
    setTag(next)
    scrollTo({ top: 0 })
  }
  return [tag, pick] as const
}

function tagInAddress(): string | null {
  return new URLSearchParams(location.search).get('tag') || null
}

/** The text once typing pauses. Clearing it takes effect at once. */
function useSettled(text: string): string {
  const [settled, setSettled] = useState(text)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), TYPING_PAUSE_MS)
    return () => clearTimeout(timer)
  }, [text])
  return text === '' ? '' : settled
}

/** The link someone typed, or null if it reads as a search. "example.com/page" is a link, but "node.js" may not be. */
function asLink(text: string): string | null {
  const typed = text.trim()
  if (/^https?:\/\/[^\s/]+\S*$/i.test(typed)) return URL.canParse(typed) ? typed : null
  const full = `https://${typed}`
  return /^(www\.[^\s/]+\.\S+|[\w-]+(\.[\w-]+)+\/\S*)$/i.test(typed) && URL.canParse(full) ? full : null
}
