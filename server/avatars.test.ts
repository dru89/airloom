import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { AvatarFetcher } from './avatars.ts'

const PICTURE = 'https://cdn.bsky.app/img/avatar/plain/did:plc:a/cid'
mock.method(console, 'warn', () => {})

test('asks once for each account, 25 at a time, and remembers who has no picture', async () => {
  const asked: number[] = []
  const avatars = new AvatarFetcher(async (url) => {
    const dids = new URL(url).searchParams.getAll('actors')
    asked.push(dids.length)
    return { profiles: dids.filter((did) => did === 'did:plc:0').map((did) => ({ did, avatar: PICTURE })) }
  })
  const dids = Array.from({ length: 30 }, (_, i) => `did:plc:${i}`)
  const avatarOf = await avatars.find(dids)
  assert.equal(avatarOf('did:plc:0'), PICTURE.replace('/avatar/', '/avatar_thumbnail/'))
  assert.equal(avatarOf('did:plc:1'), null)
  await avatars.find(dids)
  assert.deepEqual(asked, [25, 5])
})

test('leaves out labelled pictures and ones from other hosts', async () => {
  const profiles = [
    { did: 'did:plc:a', avatar: PICTURE, labels: [{ val: 'porn' }] },
    { did: 'did:plc:b', avatar: 'https://tracker.example/pixel.gif' },
  ]
  const avatarOf = await new AvatarFetcher(async () => ({ profiles })).find(['did:plc:a', 'did:plc:b'])
  assert.deepEqual([avatarOf('did:plc:a'), avatarOf('did:plc:b')], [null, null])
})

test('answers without pictures when Bluesky is slow or down', async () => {
  let finish = () => {}
  const slow = new AvatarFetcher(async () => {
    await new Promise<void>((resolve) => (finish = resolve))
    return { profiles: [{ did: 'did:plc:a', avatar: PICTURE }] }
  })
  assert.equal((await slow.find(['did:plc:a'], 5))('did:plc:a'), null)
  finish()
  assert.ok((await slow.find(['did:plc:a']))('did:plc:a'), 'the late answer is kept')
  const down = new AvatarFetcher(async () => Promise.reject(new Error('down')))
  assert.equal((await down.find(['did:plc:a']))('did:plc:a'), null)
})
