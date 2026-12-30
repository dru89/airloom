import { type KeyboardEvent, type SubmitEvent, useLayoutEffect, useRef, useState } from 'react'
import type { EditSaveRequest } from '../shared/api.ts'
import { call, messageOf } from './api.ts'
import { hostOf, withoutScheme } from './links.ts'
import type { Editing, Saving } from './SaveButton.tsx'
import { WIDE } from './wide.ts'

/** How many tags to show at once, though every chosen one shows, with at least a few others. */
const TAGS_SHOWN = 8
const OTHERS_SHOWN = 4
const roomBeside = (chosen: string[]) => Math.max(TAGS_SHOWN - chosen.length, OTHERS_SHOWN)
/** Pixels between the editor and what opened it, and between it and the window's edge. */
const GAP = 8
const EDGE = 16

const AND = new Intl.ListFormat('en-US')

/** The open editor, if there is one. A page needs this once, whatever opens it. */
export function SaveEditor({ saving: { editing, canWrite, finishEditing } }: { saving: Saving }) {
  return editing && <Editor editing={editing} canWrite={canWrite ?? false} onFinish={finishEditing} />
}

interface EditorProps {
  editing: Editing
  canWrite: boolean
  onFinish: Saving['finishEditing']
}

/** The note and tags on a save, and a way to remove it. Beside the button on a wide screen, and a sheet on a narrow one. */
function Editor({ editing: { save, count, allTags, opener, inYourSaves }, canWrite, onFinish }: EditorProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const tagList = useRef<HTMLDivElement>(null)
  const [note, setNote] = useState(save.saverNote ?? '')
  const [title, setTitle] = useState(save.saverTitle ?? '')
  const [description, setDescription] = useState(save.saverDescription ?? '')
  const [tags, setTags] = useState(save.tags)
  const [newTag, setNewTag] = useState('')
  const [offered, setOffered] = useState(() => [...save.tags, ...allTags.map(({ name }) => name).filter((name) => !save.tags.includes(name)).slice(0, roomBeside(save.tags))])
  const [busy, setBusy] = useState(false)
  /** Whether to ask before removing. Null until it has been asked once. */
  const [isAsking, setIsAsking] = useState<boolean>()
  const [message, setMessage] = useState<string | null>(null)

  useLayoutEffect(() => {
    const { current } = dialog
    if (!current || current.open) return
    current.showModal()
    // On a phone the keyboard would cover half the sheet, so leave it until a field is tapped.
    if (WIDE.matches) current.querySelector('textarea')?.focus()
    else current.focus()
    // Narrowing the tags must not make the editor jump about.
    if (tagList.current) tagList.current.style.minHeight = `${tagList.current.offsetHeight}px`
    placeBeside(current, opener)
  }, [opener])

  const everyTag = [...new Set([...offered, ...allTags.map(({ name }) => name)])]
  /** The tag as it is already written elsewhere, so that "Design" doesn't become a second "design". */
  const existing = (name: string) => everyTag.find((tag) => tag.toLowerCase() === name.toLowerCase())
  const typed = newTag.trim().toLowerCase()
  const allMatches = everyTag.filter((tag) => !tags.includes(tag) && tag.toLowerCase().includes(typed))
  const matches = allMatches.slice(0, roomBeside(tags) - 1) // the last place is for adding what was typed
  const hidden = typed ? allMatches.length - matches.length : everyTag.length - offered.length
  const countOf = (name: string) => allTags.find((tag) => tag.name === name)?.count
  // Text left in the box is not a tag until it is added, as it may only have been a search.
  const request: EditSaveRequest = {
    ...(title.trim() !== (save.saverTitle ?? '').trim() && { title }),
    ...(description.trim() !== (save.saverDescription ?? '').trim() && { description }),
    ...(note.trim() !== (save.saverNote ?? '').trim() && { note }),
    ...((tags.length !== save.tags.length || tags.some((tag) => !save.tags.includes(tag))) && { tags }),
  }
  const isChanged = Object.keys(request).length > 0
  /** What goes with the save, and wouldn't come back by saving the link again. */
  const words = [...(save.saverNote ? ['note'] : []), ...(save.saverTitle ? ['title'] : []), ...(save.tags.length > 0 ? [save.tags.length > 1 ? 'tags' : 'tag'] : [])]

  function finish(did: Parameters<typeof onFinish>[0]) {
    dialog.current?.close()
    if (opener instanceof HTMLElement) opener.focus()
    onFinish(did)
  }

  async function run(action: () => Promise<void>, did: 'edited' | 'removed') {
    setBusy(true)
    setMessage(null)
    try {
      await action()
      finish(did)
    } catch (err) {
      setMessage(messageOf(err))
      setBusy(false)
    }
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isChanged) void run(() => call('PATCH', `/api/saves/${save.rkey}`, request), 'edited')
    else finish('nothing')
  }

  function addTyped() {
    const names = newTag.split(',').map((name) => name.trim()).filter(Boolean)
    choose([...new Set([...tags, ...names.map((name) => existing(name) ?? name)])])
    field.current?.focus()
  }

  function toggle(tag: string) {
    if (tags.includes(tag)) setTags(tags.filter((each) => each !== tag))
    else choose([...tags, tag]) // what was typed was to find this
  }

  function choose(all: string[]) {
    setTags(all)
    setOffered([...new Set([...offered, ...all])])
    setNewTag('')
  }

  function addOnKey(event: KeyboardEvent) {
    if ((event.key !== 'Enter' && event.key !== ',') || event.nativeEvent.isComposing) return
    if (event.key === 'Enter' && !typed) return // submits the form
    event.preventDefault()
    addTyped()
  }

  const remove = () => void run(() => call('DELETE', `/api/saves/${save.rkey}`), 'removed')

  const tagButton = (tag: string) => (
    <button key={tag} type="button" aria-pressed={tags.includes(tag)} onClick={() => toggle(tag)}>
      <span>{tag}</span>{countOf(tag) && <small title={`On ${countOf(tag)} of your saves`}>{countOf(tag)}</small>}
    </button>
  )
  const canEdit = canWrite && save.source === 'community'
  return (
    <dialog
      ref={dialog}
      className="editor"
      tabIndex={-1}
      aria-labelledby="editor-title"
      onCancel={(event) => {
        event.preventDefault()
        if (busy) return
        if (isAsking) setIsAsking(false)
        else finish('nothing')
      }}
      // A browser may close it without asking when Back or Escape is pressed twice.
      onClose={() => onFinish('nothing')}
      // Pressing outside closes it, unless that would lose something.
      onClick={(event) => event.target === dialog.current && !busy && !(canEdit && isChanged) && finish('nothing')}
    >
      <form onSubmit={submit}>
        <div className="fields" inert={isAsking}>
          <h2 id="editor-title">{save.saverTitle ?? save.pageTitle ?? withoutScheme(save.url)}</h2>
          <p className="hint">
            {hostOf(save.url)}, saved {new Date(save.savedAt).toLocaleDateString([], { dateStyle: 'medium' })}
            {count > 1 && !inYourSaves && <>. You saved this {count} times, and this is {save.source === 'community' ? 'the latest' : 'one of them'}. <a className="text" href="/saves">See them all</a></>}
          </p>
          {canEdit ? (
            <>
              <label>
                Why keep it?
                <textarea name="note" rows={3} value={note} onChange={(event) => setNote(event.target.value)} />
              </label>
              <div role="group" aria-labelledby="editor-tags">
                <span id="editor-tags" className="label">Tags</span>
                <input
                  ref={field}
                  aria-label="Find or add a tag"
                  placeholder="Find or add a tag"
                  autoCapitalize="none"
                  autoComplete="off"
                  enterKeyHint="done"
                  value={newTag}
                  onChange={(event) => setNewTag(event.target.value)}
                  onKeyDown={addOnKey}
                />
                <div ref={tagList} className="tags">
                  {(typed ? matches : offered).map(tagButton)}
                  {hidden > 0 && <span className="hint">{hidden} more</span>}
                  {typed && !existing(newTag.trim()) && <button type="button" className="add" onClick={addTyped}><span>+ Add “{newTag.trim()}”</span></button>}
                  {typed && tags.map(tagButton)}
                </div>
              </div>
              {inYourSaves && (
                <label>
                  Title
                  <input name="title" autoComplete="off" value={title} placeholder={save.pageTitle ?? ''} onChange={(event) => setTitle(event.target.value)} />
                </label>
              )}
              {inYourSaves && save.saverDescription && (
                <label>
                  Description
                  <textarea name="description" rows={2} value={description} onChange={(event) => setDescription(event.target.value)} />
                </label>
              )}
            </>
          ) : (
            <>
              {save.saverNote && <p className="said">{save.saverNote}</p>}
              <p className="hint">
                {save.source === 'semble' ? (
                  <>You saved this on Semble. <a className="text" href={`https://semble.so/url?${new URLSearchParams({ id: save.url })}`}>Change it there</a>.</>
                ) : (
                  <>Strandline can’t change this account’s saves yet. <a className="text" href="/saves">See why</a></>
                )}
              </p>
            </>
          )}
        </div>
        {message && <p role="alert">{message}</p>}
        {isAsking ? (
          <div role="group" aria-labelledby="remove-question" aria-describedby="remove-words">
            <p id="remove-words" className="hint">This also deletes your {AND.format(words)}.</p>
            {/* Neither button is where "Remove save" was, so pressing that twice removes nothing. */}
            <div className="finish">
              {/* Said here, as a longer word in the button would squeeze this onto two lines. */}
              <strong id="remove-question">{busy ? 'Removing…' : 'Remove save?'}</strong>
              <button type="button" className="pill" autoFocus disabled={busy} onClick={() => setIsAsking(false)}>Keep it</button>
              <button type="button" className="pill danger" disabled={busy} onClick={remove}>Remove</button>
            </div>
          </div>
        ) : (
          <>
            {canEdit && <p className="hint">{inYourSaves ? 'Anyone can see all of this.' : 'Anyone can see your notes and tags.'}</p>}
            <div className="finish">
              {canEdit && (
                <button type="button" className="text" autoFocus={isAsking === false} disabled={busy} onClick={words.length > 0 ? () => setIsAsking(true) : remove}>Remove save</button>
              )}
              <button className="pill primary" disabled={busy}>{busy ? 'Saving…' : 'Done'}</button>
            </div>
          </>
        )}
      </form>
    </dialog>
  )
}

/**
 * Puts the editor below what opened it, or above, or to one side, wherever it fits without covering
 * it. It scrolls with the page. styles.css ignores this on a narrow screen.
 */
function placeBeside(editor: HTMLElement, opener: Element) {
  const near = opener.getBoundingClientRect()
  const { offsetWidth: width, offsetHeight: height } = editor
  const within = (start: number, size: number, room: number) => Math.max(Math.min(start, room - size - EDGE), EDGE)
  const below = near.bottom + GAP
  const above = near.top - GAP - height
  let left = near.right - width >= EDGE ? near.right - width : near.left
  let top = below
  if (below + height + EDGE > innerHeight) {
    top = above
    if (above < EDGE) left = near.left - GAP - width >= EDGE ? near.left - GAP - width : near.right + GAP
  }
  editor.style.setProperty('--left', `${within(left, width, innerWidth) + scrollX}px`)
  editor.style.setProperty('--top', `${within(top, height, innerHeight) + scrollY}px`)
}
