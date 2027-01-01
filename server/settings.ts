// Settings from the environment. With none, the server is for this machine alone.

/** Accounts Strandline may write to. */
export type WriteList = Pick<ReadonlySet<string>, 'has'>

const ANYONE: WriteList = { has: () => true }

export function readSettings(env: Record<string, string | undefined>) {
  const port = Number(env.PORT ?? 3000)
  // Not localhost: a cookie set on one is not sent to the other.
  const origin = parseOrigin(env.PUBLIC_URL || `http://127.0.0.1:${port}`)
  const isHosted = origin.startsWith('https:')
  const allowlist = parseAllowlist(env.WRITE_ALLOWLIST ?? '')
  const anyoneCanSave = parseSwitch('ANYONE_CAN_SAVE', env.ANYONE_CAN_SAVE)
  // Records are public, so a copy on someone's own machine must never write for just anyone.
  if (anyoneCanSave && !isHosted) throw new Error('ANYONE_CAN_SAVE is only for a server whose PUBLIC_URL starts with https://')
  if (isHosted && !env.OAUTH_PRIVATE_KEY) throw new Error('A server with an https:// PUBLIC_URL needs OAUTH_PRIVATE_KEY. Make one with: npm run oauth-key')
  return {
    port,
    origin,
    isHosted,
    listenHost: env.LISTEN_HOST || '127.0.0.1',
    metricsPort: env.METRICS_PORT ? parseCount('METRICS_PORT', env.METRICS_PORT) : null,
    oauthPrivateKey: isHosted ? env.OAUTH_PRIVATE_KEY! : null,
    membersMax: parseCount('MEMBERS_MAX', env.MEMBERS_MAX || '200'),
    notifyUrl: env.NOTIFY_URL || null,
    clientIpHeader: env.CLIENT_IP_HEADER || null,
    iosAppId: parseAppId(env.IOS_APP_ID),
    writeList: anyoneCanSave ? ANYONE : allowlist,
    canWriteTo: anyoneCanSave ? 'anyone' : [...allowlist].join(', '),
  }
}

/** An address with nothing after the host. OAuth accepts plain HTTP only on this machine. */
function parseOrigin(value: string): string {
  const url = URL.parse(value)
  const isAllowed = url?.protocol === 'https:' || (url?.protocol === 'http:' && url.hostname === '127.0.0.1')
  if (!url || !isAllowed || url.href !== `${url.origin}/`) {
    throw new Error(`PUBLIC_URL takes an address such as https://example.com, or http://127.0.0.1:3000 on your own machine, not "${value}"`)
  }
  return url.origin
}

/** An Apple team ID and a bundle ID, which is how Apple names an app. */
function parseAppId(value = ''): string | null {
  if (value && !/^[A-Z0-9]{10}(\.[A-Za-z0-9-]+)+$/.test(value)) throw new Error(`IOS_APP_ID takes a team ID and a bundle ID, such as ABCDE12345.com.example.app, not "${value}"`)
  return value || null
}

function parseSwitch(name: string, value = ''): boolean {
  if (!['', 'true', 'false'].includes(value)) throw new Error(`${name} takes true or false, not "${value}"`)
  return value === 'true'
}

function parseCount(name: string, value: string): number {
  if (!/^\d+$/.test(value)) throw new Error(`${name} takes a number, not "${value}"`)
  return Number(value)
}

export function parseAllowlist(value: string): ReadonlySet<string> {
  const dids = value.split(',').map((did) => did.trim()).filter(Boolean)
  const bad = dids.find((did) => !/^did:(plc|web):\S+$/.test(did))
  if (bad) throw new Error(`WRITE_ALLOWLIST takes DIDs separated by commas, not "${bad}"`)
  return new Set(dids)
}
