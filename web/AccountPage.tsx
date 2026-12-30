import type { AccountResponse, Me } from '../shared/api.ts'
import { Face } from './Face.tsx'
import { Feed, pollFeed } from './Feed.tsx'
import { accountName } from './links.ts'
import { useSaving } from './SaveButton.tsx'
import { SaveEditor } from './SaveEditor.tsx'
import type { SignInReason } from './SignIn.tsx'
import { TopLinks } from './TopLinks.tsx'
import { usePages } from './usePages.ts'

/** Saving a link here changes nothing in the list but its button. */
const nothingToReload = () => Promise.resolve()

/** `name` is a handle or DID, still encoded as it was in this page's address. */
export function AccountPage({ name, me, onSignIn }: { name: string; me: Me | null; onSignIn: (reason: SignInReason) => void }) {
  const feed = usePages<AccountResponse>(`/api/accounts/${name}`, pollFeed)
  const saving = useSaving(me, nothingToReload, onSignIn)
  const first = feed.pages?.[0]
  return (
    <main>
      {first && (
        <header className="subject">
          <Face account={first.account} className={first.account.relation} />
          <div>
            <h1>{accountName(first.account)}</h1>
            <p><About account={first} /></p>
          </div>
          <a className="pill" href={`https://bsky.app/profile/${first.account.did}`}>Bluesky profile</a>
        </header>
      )}
      <div className="columns">
        <Feed feed={feed} saving={saving} list="everyone" isOneAccount empty="No links from this account." />
        <TopLinks from="everyone" title="Popular this week" />
      </div>
      <SaveEditor saving={saving} />
    </main>
  )
}

function About({ account: { account, includesShares } }: { account: AccountResponse }) {
  if (account.relation === 'you') return <>This is how others see your saves. <a className="text" href="/saves">Edit them in Your saves</a></>
  return includesShares ? 'Links saved or posted by this account, which you follow.' : 'Links saved by this account.'
}
