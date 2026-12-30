// Prints a new private key for OAUTH_PRIVATE_KEY. Changing the key ends every sign-in.
import { randomUUID } from 'node:crypto'
import { JoseKey } from '@atproto/jwk-jose'

const key = await JoseKey.generate(['ES256'], randomUUID())
console.log(JSON.stringify(key.privateJwk))
