import { useEffect, useState } from 'react'
import type { Me } from '../shared/api.ts'
import { call, messageOf } from './api.ts'
import { AccountPage } from './AccountPage.tsx'
import { DomainPage } from './DomainPage.tsx'
import { FriendsPage } from './FriendsPage.tsx'
import { Header } from './Header.tsx'
import { PopularPage } from './PopularPage.tsx'
import { PrivacyPage } from './PrivacyPage.tsx'
import { SavesPage } from './SavesPage.tsx'
import { SignInDialog, signInProblem, SignInPage, type SignInReason, unfinished } from './SignIn.tsx'

const PAGES = [
  { path: '/', name: 'Popular' },
  { path: '/friends', name: 'Friends' },
  { path: '/saves', name: 'Your saves' },
]

/** Whether anyone was signed in last time, so that the pitch for signing in doesn't flash on Popular for those who have. */
const SIGNED_IN_KEY = 'signed-in'

export function App() {
  const [me, setMe] = useState<Me | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    call<Me>('GET', '/api/me').then(
      (found) => {
        if (found.account) localStorage.setItem(SIGNED_IN_KEY, 'yes')
        else localStorage.removeItem(SIGNED_IN_KEY)
        setMe(found)
      },
      (err: unknown) => setProblem(messageOf(err)),
    )
  }, [])
  const isSignedIn = me ? me.account !== null : localStorage.getItem(SIGNED_IN_KEY) !== null
  const [asking, setAsking] = useState(signInProblem ? unfinished : null)

  async function signOut() {
    try {
      await call('POST', '/api/logout')
      location.assign('/')
    } catch (err) {
      setProblem(messageOf(err))
    }
  }

  // Signed out, these have the sign-in form in them.
  const needsAccount = ['/friends', '/saves'].includes(location.pathname)
  return (
    <>
      <Header pages={PAGES} me={me} onSignOut={signOut} onSignIn={needsAccount ? null : () => setAsking({})} />
      {problem && <p role="alert">{problem}</p>}
      <Page me={me} isSignedIn={isSignedIn} onSignIn={setAsking} />
      <footer><a href="/privacy">Privacy and contact</a></footer>
      {asking && !needsAccount && me && !me.account && <SignInDialog reason={asking} onClose={() => setAsking(null)} />}
    </>
  )
}

function Page({ me, isSignedIn, onSignIn }: { me: Me | null; isSignedIn: boolean; onSignIn: (reason: SignInReason) => void }) {
  const [, kind, name] = location.pathname.split('/')
  if (!kind) return <PopularPage me={me} isSignedIn={isSignedIn} onSignIn={onSignIn} />
  if (kind === 'privacy') return <PrivacyPage />
  if (kind === 'account' && name) return <AccountPage name={name} me={me} onSignIn={onSignIn} />
  if (kind === 'domain' && name) return <DomainPage domain={name} me={me} onSignIn={onSignIn} />
  if (kind === 'friends') {
    if (!me) return null
    if (me.account) return <FriendsPage me={me} />
    return <SignInPage title="From people you follow" reason="Links saved or posted by people you follow on Bluesky, and what they said about them." />
  }
  if (kind === 'saves') {
    if (!me) return null
    if (me.account) return <SavesPage me={me} />
    return <SignInPage title="Your saves" reason="Keep links, with a note on why. Strandline stores them in your own account, where anyone can see them." />
  }
  return <main><h1>There is nothing at this address</h1></main>
}
