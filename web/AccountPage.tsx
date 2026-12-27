import type { AccountResponse } from '../shared/api.ts'
import { accountName } from './links.ts'
import { LinkList, pollFeed, whatTheyDid } from './LinkList.tsx'
import { usePages } from './usePages.ts'

/** `account` is a handle or DID, still encoded as it was in this page's address. */
export function AccountPage({ account }: { account: string }) {
  const feed = usePages<AccountResponse>(`/api/accounts/${account}`, pollFeed)
  const first = feed.pages?.[0]
  return (
    <>
      {first && (
        <header>
          <h1>{accountName(first.account)}</h1>
          <p>
            Links this account saved{first.includesShares && ' or posted'}.{' '}
            <a href={`https://bsky.app/profile/${first.account.did}`}>Bluesky profile</a>
          </p>
        </header>
      )}
      <LinkList feed={feed} list="everyone" who={(activity) => <span className="did">{whatTheyDid(activity)}</span>} empty="No links from this account." />
    </>
  )
}
