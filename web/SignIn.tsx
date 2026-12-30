import { type SubmitEvent, useEffect, useRef, useState } from 'react'
import type { SignInRequest, SignInResponse } from '../shared/api.ts'
import { call, messageOf } from './api.ts'
import { HandleInput } from './HandleInput.tsx'
import { withoutScheme } from './links.ts'
import { TopLinks } from './TopLinks.tsx'

const result = takeParam('sign-in')
const until = takeParam('until')
/** What to say about a sign-in that has just come back without working, or null. */
export const signInProblem = result === 'failed' ? 'That sign-in didn’t finish. Try again.' : result === 'waiting' ? waitingMessage(until) : null

function waitingMessage(day: string | null): string {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return 'Strandline has no room for new people right now, but you’re in line for a place. It can’t message you, so sign in again another day to check.'
  // Noon, so that it is the same day almost everywhere.
  const date = new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
  return `You’re in line for a place. Strandline lets in a few new people each day, and your turn should come by ${date}. It can’t message you, so sign in again then.`
}

/** The link someone pressed Save on before signing in. */
export const linkToSave = takeParam('link')

/** Reads something from the address, then removes it so that reloading doesn't repeat it. */
function takeParam(name: string): string | null {
  const url = new URL(location.href)
  const value = url.searchParams.get(name)
  if (value !== null) {
    url.searchParams.delete(name)
    history.replaceState(null, '', url)
  }
  return value
}

/** What someone was doing when they were asked to sign in. */
export interface SignInReason {
  /** The link they pressed Save on. It is picked out when they come back. */
  link?: { url: string; title: string }
}

/** What someone was doing when a sign-in failed, so that trying again carries on with it. */
export const unfinished: SignInReason | null = linkToSave ? { link: { url: linkToSave, title: withoutScheme(linkToSave) } } : {}

/** Asks someone to sign in over the page they are on, which they come back to. */
export function SignInDialog({ reason: { link }, onClose }: { reason: SignInReason; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current?.showModal() // which focuses the close button, as it comes first
    dialog.current?.querySelector('input')?.focus()
  }, [])
  function close() {
    dialog.current?.close() // puts focus back where it was
    onClose()
  }
  return (
    <dialog
      ref={dialog}
      className="sign-in"
      aria-labelledby="sign-in-title"
      onClose={onClose}
      onClick={(event) => event.target === dialog.current && close()} // the backdrop
    >
      <div>
        <button className="close" aria-label="Close" onClick={close}>
          <svg width="18" height="18" viewBox="0 0 18 18" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M3 3l12 12M15 3L3 15" /></svg>
        </button>
        <h2 id="sign-in-title">{link ? 'Sign in to save this link' : 'Sign in'}</h2>
        <p>{link ? link.title : 'Save links, and see what people you follow are saving.'}</p>
        <SignInForm returnTo={returnPath(link?.url)} />
      </div>
    </dialog>
  )
}

/** This page, with the link to pick out on it. */
function returnPath(link?: string): string {
  const params = new URLSearchParams(location.search)
  if (link !== undefined) params.set('link', link)
  return params.size > 0 ? `${location.pathname}?${params}` : location.pathname
}

/** Stands in for a page that is about the signed-in account. */
export function SignInPage({ title, reason }: { title: string; reason: string }) {
  return (
    <main className="signed-out">
      <div className="columns">
        <div>
          <h1>{title}</h1>
          <p className="lead-in">{reason}</p>
          <div className="sign-in"><SignInForm returnTo={location.pathname} /></div>
        </div>
        <TopLinks from="everyone" title="Popular this week" />
      </div>
    </main>
  )
}

function SignInForm({ returnTo }: { returnTo: string }) {
  const [message, setMessage] = useState(signInProblem)
  const [busy, setBusy] = useState(false)

  // Pressing Back from the account's server can bring this page back just as it was left.
  useEffect(() => {
    const allowRetry = () => setBusy(false)
    addEventListener('pageshow', allowRetry)
    return () => removeEventListener('pageshow', allowRetry)
  }, [])

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const account = new FormData(event.currentTarget).get('account') as string
    setBusy(true)
    setMessage(null)
    try {
      const { url } = await call<SignInResponse>('POST', '/api/login', { account, returnTo } satisfies SignInRequest)
      location.assign(url)
    } catch (err) {
      setMessage(messageOf(err))
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit}>
      <HandleInput name="account" label="Your Bluesky handle" />
      {message && <p role="alert">{message}</p>}
      <button className="pill primary" disabled={busy}>{busy ? 'Opening your server…' : 'Continue'}</button>
      <p className="hint">You’ll enter your password on your account’s own server, and Strandline never sees it. You can use any atproto account. <a className="text" href="/privacy">What Strandline keeps</a></p>
    </form>
  )
}
