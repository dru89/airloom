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
      <a className="brand" href="/"><Mark />Airloom</a>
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

/** Three days of saves, the last one yours. */
function Mark() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
      <path fill="currentColor" d="M0 16h6v4H0zM8 16h6v4H8zM8 10h6v4H8zM16 16h6v4h-6zM16 10h6v4h-6z" />
      <path fill="var(--you)" d="M16 4h6v4h-6z" />
    </svg>
  )
}
