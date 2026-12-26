const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'yclid', 'twclid', 'ttclid',
  'igsh', 'igshid', 'srsltid', 'mc_cid', 'mc_eid', 'mkt_tok', '_hsenc', '_hsmi', 'vero_id',
  'oly_anon_id', 'oly_enc_id', 'ref_src',
])

/**
 * The key that groups saves and shares of the same page, or null if the URL is not http(s).
 * Only a grouping key: always send people to an original URL.
 */
export function normalizeUrl(input: string): string | null {
  const url = URL.parse(input)
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null

  // URL has already lowercased the host and dropped the scheme's default port.
  const host = url.hostname.replace(/^www\.(?=.*\.)/, '')
  const port = url.port ? `:${url.port}` : ''
  const path = url.pathname.replace(/\/$/, '')
  const query = url.search.slice(1).split('&').filter((pair) => pair && !isTracking(pair)).join('&')
  const fragment = /^#[/!]/.test(url.hash) ? url.hash : ''

  return `https://${host}${port}${path}${query && `?${query}`}${fragment}`
}

function isTracking(pair: string): boolean {
  const name = pair.split('=', 1)[0]!.toLowerCase()
  return name.startsWith('utm_') || TRACKING_PARAMS.has(name)
}
