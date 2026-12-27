import { type SubmitEvent, useState } from 'react'
import type { SignInResponse } from '../shared/api.ts'
import { call, messageOf } from './api.ts'

export function SignIn({ title, reason }: { title: string; reason: string }) {
  const failed = new URLSearchParams(location.search).get('sign-in') === 'failed'
  const [message, setMessage] = useState(failed ? 'That sign-in did not finish. Try again.' : null)
  const [busy, setBusy] = useState(false)

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const account = new FormData(event.currentTarget).get('account')
    setBusy(true)
    setMessage(null)
    try {
      const { url } = await call<SignInResponse>('POST', '/api/login', { account })
      location.assign(url)
    } catch (err) {
      setMessage(messageOf(err))
      setBusy(false)
    }
  }

  return (
    <>
      <header>
        <h1>{title}</h1>
        <p>Sign in with a Bluesky or other atproto account {reason}.</p>
      </header>
      <form className="card" onSubmit={submit}>
        <label>
          Handle
          <input name="account" required placeholder="you.bsky.social" autoComplete="username" autoCapitalize="none" spellCheck={false} />
        </label>
        <p className="hint">You enter your password on your account’s own server. Airloom never sees it.</p>
        {message && <p role="alert">{message}</p>}
        <button disabled={busy}>{busy ? 'Opening your server…' : 'Sign in'}</button>
      </form>
    </>
  )
}
