export function hostOf(url: string): string {
  return new URL(url).hostname.replace(/^www\.(?=.*\.)/, '') // as normalized URLs do
}

/** What to call a link that has no title. */
export function withoutScheme(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')
}

export function accountName({ handle, did }: { handle: string | null; did: string }): string {
  return handle ? `@${handle}` : `${did.slice(0, 16)}…`
}

/** Stands in for an account's picture. */
export function initialOf(account: { handle: string | null; did: string }): string {
  return accountName(account).replace('@', '').charAt(0).toUpperCase()
}
