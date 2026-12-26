import { useEffect, useState } from 'react'
import type { Me } from '../shared/api.ts'
import { call, messageOf } from './api.ts'
import { accountName } from './links.ts'
import { PopularPage } from './PopularPage.tsx'
import { SavesPage } from './SavesPage.tsx'
import { SignIn } from './SignIn.tsx'

export function App() {
  const onSaves = location.pathname === '/saves'
  const [me, setMe] = useState<Me | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    call<Me>('GET', '/api/me').then(setMe, (err: unknown) => setProblem(messageOf(err)))
  }, [])

  async function signOut() {
    try {
      await call('POST', '/api/logout')
      location.assign('/')
    } catch (err) {
      setProblem(messageOf(err))
    }
  }

  return (
    <main>
      <nav>
        <a className="brand" href="/">Airloom</a>
        <a href="/" aria-current={onSaves ? undefined : 'page'}>Popular</a>
        <a href="/saves" aria-current={onSaves ? 'page' : undefined}>Your saves</a>
        {me?.account && (
          <span className="account">
            {accountName(me.account)} <button className="quiet" onClick={signOut}>Sign out</button>
          </span>
        )}
      </nav>
      {problem && <p role="alert">{problem}</p>}
      {!onSaves && <PopularPage />}
      {onSaves && me && (me.account ? <SavesPage canWrite={me.account.canWrite} did={me.account.did} /> : <SignIn />)}
    </main>
  )
}
