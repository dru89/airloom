import type { Me } from '../shared/api.ts'
import { Face } from './Face.tsx'
import { accountName } from './links.ts'
import { AccountName } from './names.tsx'
import { ThemeMenu } from './ThemeMenu.tsx'

interface HeaderProps {
  /** The tabs, or none when signed out, as all but Popular need an account. */
  pages: { path: string; name: string }[]
  /** Null until it is known. */
  me: Me | null
  onSignOut: () => void
  /** Null when the page already has the sign-in form in it. */
  onSignIn: (() => void) | null
}

export function Header({ pages, me, onSignOut, onSignIn }: HeaderProps) {
  return (
    <header className="bar">
      <a className="brand" href="/"><Mark />Strandline</a>
      {pages.length > 0 && (
        <nav>
          {pages.map(({ path, name }) => (
            <a key={path} href={path} aria-current={path === location.pathname ? 'page' : undefined}>{name}</a>
          ))}
        </nav>
      )}
      <ThemeMenu />
      {me && !me.account && onSignIn && <button className="pill" onClick={onSignIn}>Sign in</button>}
      {me?.account && (
        <>
          <button className="account" popoverTarget="account-menu" aria-label={`Your account, ${accountName(me.account)}`}><Face account={me.account} className="you" /></button>
          <div id="account-menu" className="menu" popover="auto">
            <AccountName account={me.account} />
            <button className="pill" onClick={onSignOut}>Sign out</button>
          </div>
        </>
      )}
    </header>
  )
}

/** Two tide lines, the newer one with your save on top. The files in brand/ have the mark for larger sizes. */
function Mark() {
  return (
    <svg width="24" height="24" viewBox="0 0 16 16" aria-hidden="true">
      <path fill="currentColor" d="M0 4h4v3H0zM4 2h4v3H4zM12 3h4v3h-4z" />
      <path fill="var(--you)" d="M8 1h4v3H8z" />
      <path fill="currentColor" opacity=".5" d="M0 10h4v3H0zM4 8h4v3H4zM8 9h4v3H8zM12 12h4v3h-4z" />
    </svg>
  )
}
