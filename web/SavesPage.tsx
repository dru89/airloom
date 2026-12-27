import { type SubmitEvent, useState } from 'react'
import type { DomainList, EditSaveRequest, NewSaveRequest, OwnSave, SavesResponse } from '../shared/api.ts'
import { call, messageOf } from './api.ts'
import { LinkTitle } from './names.tsx'
import { TITLES_POLL_MS, usePages } from './usePages.ts'

export const pollSaves = (page: SavesResponse) => (page.titlesPending ? TITLES_POLL_MS : null)

export function SavesPage({ canWrite, did }: { canWrite: boolean; did: string }) {
  const saves = usePages<SavesResponse>('/api/saves', pollSaves)
  return (
    <>
      <header>
        <h1>Your saves</h1>
        <p>Saves are public. Anyone can see them, in any app that reads them.</p>
      </header>
      {canWrite ? (
        <NewSave onSaved={saves.reload} />
      ) : (
        <p className="card">
          Airloom can’t write to this account. To allow it, add <code>{did}</code> to <code>WRITE_ALLOWLIST</code> in <code>.env</code> and restart.
        </p>
      )}
      <SaveList saves={saves} canWrite={canWrite} onChanged={saves.reload} list="you" empty="Nothing saved yet." />
    </>
  )
}

interface SaveListProps {
  saves: ReturnType<typeof usePages<SavesResponse>>
  canWrite: boolean
  onChanged: () => void
  /** Which list a domain opens, or null when every save here is from the page's own domain. */
  list: DomainList | null
  empty: string
}

export function SaveList({ saves: { pages, hasMore, message, showMore }, canWrite, onChanged, list, empty }: SaveListProps) {
  const saves = pages?.flatMap((page) => page.saves)
  return (
    <>
      {message && <p role="status">{message}</p>}
      {!saves && !message && <p role="status">Loading…</p>}
      {saves?.length === 0 && <p>{empty}</p>}
      <ul className="links">
        {saves?.map((save) => (
          <Save key={`${save.source}/${save.rkey}`} save={save} canWrite={canWrite && save.source === 'community'} onChanged={onChanged} list={list} />
        ))}
      </ul>
      {hasMore && <button className="quiet" onClick={showMore}>Show more</button>}
    </>
  )
}

/** Runs one request at a time and keeps its error message. */
function useAction() {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  async function run(action: () => Promise<void>) {
    setBusy(true)
    setMessage(null)
    try {
      await action()
    } catch (err) {
      setMessage(messageOf(err))
    } finally {
      setBusy(false)
    }
  }
  return { busy, message, run }
}

function fieldsOf(form: HTMLFormElement): Record<string, string> {
  return Object.fromEntries([...new FormData(form)].map(([name, value]) => [name, typeof value === 'string' ? value : '']))
}

function NewSave({ onSaved }: { onSaved: () => void }) {
  const { busy, message, run } = useAction()
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const { url = '', title, description, tags = '' } = fieldsOf(form)
    const request: NewSaveRequest = { url, title, description, tags: tags.split(',') }
    void run(async () => {
      await call('POST', '/api/saves', request)
      form.reset()
      onSaved()
    })
  }
  return (
    <form className="card" onSubmit={submit}>
      <label>
        Link
        <input name="url" type="url" required placeholder="https://" />
      </label>
      <details>
        <summary>Add a title, description or tags</summary>
        <WordFields />
        <label>
          Tags, separated by commas
          <input name="tags" />
        </label>
      </details>
      {message && <p role="alert">{message}</p>}
      <button disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
    </form>
  )
}

function WordFields({ save }: { save?: OwnSave }) {
  return (
    <>
      <label>
        Title
        <input name="title" defaultValue={save?.saverTitle ?? ''} placeholder={save?.pageTitle ?? ''} />
      </label>
      <label>
        Description
        <textarea name="description" rows={3} defaultValue={save?.saverDescription ?? ''} />
      </label>
    </>
  )
}

function Save({ save, canWrite, onChanged, list }: { save: OwnSave } & Pick<SaveListProps, 'canWrite' | 'onChanged' | 'list'>) {
  const [mode, setMode] = useState<'view' | 'edit' | 'delete'>('view')
  const { busy, message, run } = useAction()

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const { title, description } = fieldsOf(event.currentTarget)
    // Send only what changed, so an edit made meanwhile in another app survives.
    const request: EditSaveRequest = {
      ...(title !== (save.saverTitle ?? '') && { title }),
      ...(description !== (save.saverDescription ?? '') && { description }),
    }
    void run(async () => {
      await call('PATCH', `/api/saves/${save.rkey}`, request)
      setMode('view')
      onChanged()
    })
  }
  const remove = () =>
    run(async () => {
      await call('DELETE', `/api/saves/${save.rkey}`)
      onChanged()
    })

  return (
    <li>
      <LinkTitle url={save.url} title={save.saverTitle ?? save.pageTitle} list={list} />
      {save.saverDescription && <p className="description">{save.saverDescription}</p>}
      <p className="hint">
        <time dateTime={save.savedAt}>{new Date(save.savedAt).toLocaleDateString([], { dateStyle: 'medium' })}</time>
        {save.tags.map((tag) => <span key={tag}>#{tag}</span>)}
        {save.source === 'semble' && (
          <a href={`https://semble.so/url?id=${encodeURIComponent(save.url)}`}>Manage in Semble</a>
        )}
        {canWrite && mode === 'view' && (
          <>
            <button className="quiet" onClick={() => setMode('edit')}>Edit</button>
            <button className="quiet" onClick={() => setMode('delete')}>Delete</button>
          </>
        )}
        {mode === 'delete' && (
          <>
            <span>Delete this save?</span>
            <button className="quiet danger" disabled={busy} onClick={remove}>{busy ? 'Deleting…' : 'Delete'}</button>
            <button className="quiet" disabled={busy} onClick={() => setMode('view')}>Keep</button>
          </>
        )}
      </p>
      {mode === 'edit' && (
        <form onSubmit={submit}>
          <WordFields save={save} />
          <button disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>{' '}
          <button type="button" className="quiet" disabled={busy} onClick={() => setMode('view')}>Cancel</button>
        </form>
      )}
      {message && <p role="alert">{message}</p>}
    </li>
  )
}
