import { useState } from 'react'
import type { Me, NewSaveRequest, OwnSave, PopularLink, SavesResponse, TagsResponse } from '../shared/api.ts'
import { call, messageOf } from './api.ts'
import { withoutScheme } from './links.ts'
import type { SignInReason } from './SignIn.tsx'

/** What a list needs to know about a link to offer saving it. */
type SaveableLink = Pick<PopularLink, 'url' | 'pageTitle' | 'savedByYou'>

/** What the editor opens with. */
export interface Editing {
  /** The link's URL in the list it was opened from. */
  url: string
  save: OwnSave
  /** How many times the viewer has saved the link. */
  count: number
  /** The viewer's tags, the likeliest first. */
  allTags: TagsResponse['tags']
  /** What was pressed, which the editor opens beside. */
  opener: Element
  /** Opened from Your saves, which lists every save and is where titles can be changed. */
  inYourSaves: boolean
}

export type Saving = ReturnType<typeof useSaving>

/** Saves links from a list, and opens the editor for those already saved. */
export function useSaving(me: Me | null, onChanged: () => Promise<void>, onSignIn?: (reason: SignInReason) => void) {
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState<{ url: string; message: string } | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  /** Whether a link is saved, for those saved or removed here. Not every list is loaded again after a change. */
  const [known, setKnown] = useState<ReadonlyMap<string, boolean>>(new Map())
  /** Links saved here and not edited since. */
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set())

  async function run(url: string, action: () => Promise<void>) {
    if (busy) return
    setBusy(url)
    setFailed(null)
    try {
      await action()
    } catch (err) {
      setFailed({ url, message: messageOf(err) })
    } finally {
      setBusy(null)
    }
  }

  return {
    /** Null until it is known whether anyone is signed in. */
    canWrite: me && (me.account?.canWrite ?? false),
    askToSignIn: me && !me.account ? onSignIn : undefined,
    busy,
    failed,
    editing,
    isSaved: ({ url, savedByYou }: SaveableLink) => known.get(url) ?? savedByYou,
    isFresh: (url: string) => fresh.has(url),
    save: (url: string) =>
      run(url, async () => {
        await call('POST', '/api/saves', { url } satisfies NewSaveRequest)
        setKnown((before) => new Map(before).set(url, true))
        setFresh((before) => new Set(before).add(url))
        await onChanged()
      }),
    /** Opens the latest save of a link or, from Your saves, the one with this key. */
    edit: (url: string, opener: Element, rkey?: string) =>
      run(url, async () => {
        const [{ saves }, { tags }] = await Promise.all([
          call<SavesResponse>('GET', `/api/saves?${new URLSearchParams({ url })}`),
          call<TagsResponse>('GET', `/api/tags?${new URLSearchParams({ url })}`),
        ])
        const save = rkey === undefined ? (saves.find(({ source }) => source === 'community') ?? saves[0]) : saves.find((each) => each.rkey === rkey)
        if (save) return setEditing({ url, save, count: saves.length, allTags: tags, opener, inYourSaves: rkey !== undefined })
        // Removed somewhere else
        setKnown((before) => new Map(before).set(url, saves.length > 0))
        if (rkey !== undefined) await onChanged()
      }),
    /** Closes the editor, having done this to the save. */
    finishEditing: (did: 'nothing' | 'edited' | 'removed') => {
      setEditing(null)
      if (did === 'nothing' || !editing) return
      const { url, count } = editing
      if (did === 'removed') setKnown((before) => new Map(before).set(url, count > 1))
      setFresh((before) => new Set([...before].filter((each) => each !== url)))
      void onChanged()
    },
  }
}

/** Saves a link in one press. After that it says "Saved", and opens the editor. */
export function SaveButton({ link, saving: { canWrite, askToSignIn, busy, failed, isSaved, save, edit } }: { link: SaveableLink; saving: Saving }) {
  const { url } = link
  const title = link.pageTitle ?? withoutScheme(url)
  if (isSaved(link)) {
    return (
      <button className="pill save saved" aria-haspopup="dialog" aria-label={`Saved: ${title}. Edit or remove`} disabled={busy !== null} onClick={(event) => void edit(url, event.currentTarget)}>
        <Ribbon />
        <span>
          Saved
          <svg className="opens" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M1.5 3.5L5 7l3.5-3.5" /></svg>
        </span>
      </button>
    )
  }
  if (askToSignIn) {
    return (
      <button className="pill save" aria-label={`Save ${title}`} onClick={() => askToSignIn({ link: { url, title } })}>
        <Ribbon /><span>Save</span>
      </button>
    )
  }
  // Your saves explains that this account can't save.
  if (canWrite === false) return <a className="pill save" href="/saves" aria-label={`Save ${title}`}><Ribbon /><span>Save</span></a>
  return (
    <button
      className="pill save"
      disabled={canWrite === null || busy !== null}
      aria-label={`Save ${title}`}
      title={failed?.url === url ? failed.message : undefined}
      onClick={() => void save(url)}
    >
      <Ribbon /><span>{busy === url ? 'Saving…' : 'Save'}</span>
    </button>
  )
}

/** Shown under a link that was just saved. */
export function SavedNote({ url, saving: { isFresh, busy, edit } }: { url: string; saving: Saving }) {
  if (!isFresh(url)) return null
  return (
    <p className="saved-note" role="status">
      Saved. Anyone can see it. <button className="text" aria-haspopup="dialog" disabled={busy !== null} onClick={(event) => void edit(url, event.currentTarget)}>Add a note</button>
    </p>
  )
}

function Ribbon() {
  return (
    <svg className="ribbon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 3h12v18l-6-5-6 5z" />
    </svg>
  )
}
