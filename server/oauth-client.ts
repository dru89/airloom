// What Strandline tells an account's server about itself. On this machine it is a client anyone
// could claim to be. Hosted, it signs its requests, so sign-ins can last longer.
import { JoseKey } from '@atproto/jwk-jose'
import { buildAtprotoLoopbackClientMetadata, type OAuthClientMetadataInput } from '@atproto/oauth-types'
import { IS_HOSTED, OAUTH_PRIVATE_KEY, ORIGIN } from './config.ts'
import { ANNOTATION, BOOKMARK } from './records.ts'

/** To create, update and delete records in these two collections, and nothing else. */
const SCOPE = `atproto repo:${BOOKMARK} repo:${ANNOTATION}`
const REDIRECT_URI = `${ORIGIN}/api/oauth/callback`

/** The first is also the client's ID. Changing it makes Strandline a different app, which signs everyone out. */
export const METADATA_PATH = '/oauth-client-metadata.json'
export const JWKS_PATH = '/oauth-jwks.json'

const HOSTED_METADATA: OAuthClientMetadataInput = {
  client_id: `${ORIGIN as `https://${string}`}${METADATA_PATH}`,
  client_name: 'Strandline',
  client_uri: ORIGIN,
  logo_uri: `${ORIGIN as `https://${string}`}/icon-512.png`,
  policy_uri: `${ORIGIN as `https://${string}`}/privacy`,
  redirect_uris: [REDIRECT_URI],
  scope: SCOPE,
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  application_type: 'web',
  token_endpoint_auth_method: 'private_key_jwt',
  token_endpoint_auth_signing_alg: 'ES256',
  dpop_bound_access_tokens: true,
  jwks_uri: `${ORIGIN as `https://${string}`}${JWKS_PATH}`,
}

export const clientMetadata = IS_HOSTED
  ? HOSTED_METADATA
  : buildAtprotoLoopbackClientMetadata({ scope: SCOPE, redirect_uris: [REDIRECT_URI] })

export const keyset = OAUTH_PRIVATE_KEY === null ? undefined : [await readKey(OAUTH_PRIVATE_KEY)]

async function readKey(json: string): Promise<JoseKey> {
  // Not shown in the error, since it is a secret.
  const key = await JoseKey.fromJWK(json).catch(() => null)
  if (!key?.isPrivate || !key.kid || !key.algorithms.includes('ES256')) throw new Error('OAUTH_PRIVATE_KEY is not a key made by npm run oauth-key')
  return key
}
