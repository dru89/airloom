import { normalizeUrl } from './normalize-url.ts'

/**
 * SQL that picks saves or shares of links from the host in `@domain`. The range uses the index
 * on normalized_url. It also holds longer hosts such as example.com.au, so the character after
 * the host is checked too. It is missing on a front page, whose key is just `https://example.com`.
 */
export const FROM_DOMAIN = `link_id IN (
  SELECT id FROM link
  WHERE normalized_url >= 'https://' || @domain AND normalized_url < 'https://' || @domain || '@'
    AND substr(normalized_url, length('https://' || @domain) + 1, 1) IN ('', '/', '?', '#', ':')
)`

/** The host as normalized URLs write it, or null if the text is not a host and nothing more. */
export function parseDomain(text: string): string | null {
  return normalizeUrl(`https://${text}`)?.match(/^https:\/\/([^/?#:]+)$/)?.[1] ?? null
}
