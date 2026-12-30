import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { suggestAccounts } from './suggestions.ts'

mock.method(console, 'warn', () => {})

test('suggests accounts that can sign in, with a picture only if it may be shown', async () => {
  const asked: (string | null)[] = []
  const avatar = 'https://cdn.bsky.app/img/avatar/plain/did:plc:a/cid'
  const found = await suggestAccounts(' @ali', async (url) => {
    asked.push(new URL(url).searchParams.get('q'))
    return {
      actors: [
        { did: 'did:plc:a', handle: 'alice.example', displayName: 'Alice', avatar },
        { did: 'did:plc:b', handle: 'handle.invalid' },
        { did: 'did:plc:c', handle: 'ali.example', displayName: ' ', avatar, labels: [{ val: 'porn' }] },
        { handle: 'nobody.example' },
        null,
      ],
    }
  })
  assert.deepEqual(asked, ['ali'])
  assert.deepEqual(found, [
    { did: 'did:plc:a', handle: 'alice.example', displayName: 'Alice', avatarUrl: avatar.replace('/avatar/', '/avatar_thumbnail/') },
    { did: 'did:plc:c', handle: 'ali.example', displayName: null, avatarUrl: null },
  ])
})

test('suggests nothing when there is nothing to look for, or Bluesky doesn’t help', async () => {
  const mustNotAsk = async () => assert.fail('asked Bluesky')
  for (const typed of ['', ' @', 'did:plc:a', 'a'.repeat(300)]) assert.deepEqual(await suggestAccounts(typed, mustNotAsk), [])
  for (const body of [null, {}, { actors: 'x' }]) assert.deepEqual(await suggestAccounts('ali', async () => body), [])
  assert.deepEqual(await suggestAccounts('ali', async () => { throw new Error('down') }), [])
})
