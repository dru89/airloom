import type { DomainList } from '../shared/api.ts'
import { accountName, hostOf, withoutScheme } from './links.ts'

interface LinkTitleProps {
  url: string
  title: string | null
  /** Which list the domain's page should open. Null on that page itself, where the domain is plain text. */
  list: DomainList | null
}

/** A link's title, which opens the page, then its domain, which opens the domain's links. */
export function LinkTitle({ url, title, list }: LinkTitleProps) {
  const domain = hostOf(url)
  return (
    <div className="title">
      <a href={url}>{title ?? withoutScheme(url)}</a>{' '}
      {list ? <a className="domain" href={domainPath(domain, list)}>{domain}</a> : <span className="domain">{domain}</span>}
    </div>
  )
}

export function domainPath(domain: string, list: DomainList): string {
  return `/domain/${domain}${list === 'everyone' ? '' : `?list=${list}`}`
}

export function AccountName({ account }: { account: { did: string; handle: string | null } }) {
  return <a className="name" href={`/account/${account.handle ?? encodeURIComponent(account.did)}`}>{accountName(account)}</a>
}
