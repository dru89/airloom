import { useEffect, useState } from 'react'
import type { Me } from '../shared/api.ts'
import { call, messageOf } from './api.ts'
import { AccountPage } from './AccountPage.tsx'
import { DomainPage } from './DomainPage.tsx'
import { FriendsPage } from './FriendsPage.tsx'
import { AccountName } from './names.tsx'
import { PopularPage } from './PopularPage.tsx'
import { SavesPage } from './SavesPage.tsx'
import { SignIn } from './SignIn.tsx'

const PAGES = [
  { path: '/', name: 'Popular' },
  { path: '/friends', name: 'Friends' },
  { path: '/saves', name: 'Your saves' },
]

export function App() {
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
        {PAGES.map(({ path, name }) => (
          <a key={path} href={path} aria-current={path === location.pathname ? 'page' : undefined}>{name}</a>
        ))}
        {me?.account && (
          <span className="account">
            <AccountName account={me.account} /> <button className="quiet" onClick={signOut}>Sign out</button>
          </span>
        )}
      </nav>
      {problem && <p role="alert">{problem}</p>}
      <Page me={me} />
    </main>
  )
}

function Page({ me }: { me: Me | null }) {
  const [, kind, name] = location.pathname.split('/')
  if (kind === 'account' && name) return <AccountPage account={name} />
  if (kind === 'domain' && name) return <DomainPage domain={name} canWrite={me?.account?.canWrite ?? false} />
  switch (location.pathname) {
    case '/friends':
      if (!me) return null
      return me.account ? <FriendsPage /> : <SignIn title="Friends" reason="to see links from people you follow" />
    case '/saves':
      if (!me) return null
      return me.account ? <SavesPage canWrite={me.account.canWrite} did={me.account.did} /> : <SignIn title="Your saves" reason="to save links" />
    default:
      return <PopularPage />
  }
}
