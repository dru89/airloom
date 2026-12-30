import type { DomainList } from '../shared/api.ts'
import { accountName } from './links.ts'

/** Where a link is from. It opens the domain's page, unless `list` is null because this is that page. */
export function Domain({ domain, list }: { domain: string; list: DomainList | null }) {
  return list ? <a className="domain" href={domainPath(domain, list)}>{domain}</a> : <span className="domain">{domain}</span>
}

export function domainPath(domain: string, list: DomainList): string {
  return `/domain/${domain}${list === 'everyone' ? '' : `?list=${list}`}`
}

/** The viewer's saves with one tag. */
export function tagPath(tag: string): string {
  return `/saves?${new URLSearchParams({ tag })}`
}

export function accountPath({ did, handle }: { did: string; handle: string | null }): string {
  return `/account/${handle ?? encodeURIComponent(did)}`
}

export function AccountName({ account }: { account: { did: string; handle: string | null } }) {
  return <a className="name" href={accountPath(account)}>{accountName(account)}</a>
}
