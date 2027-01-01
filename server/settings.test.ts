import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readSettings } from './settings.ts'

const ALICE = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const HOSTED = { PUBLIC_URL: 'https://strandline.example', OAUTH_PRIVATE_KEY: '{}' }

test('with no settings, serves this machine alone and writes to nobody', () => {
  const { origin, isHosted, listenHost, writeList, canWriteTo } = readSettings({})
  assert.deepEqual([origin, isHosted, listenHost, canWriteTo], ['http://127.0.0.1:3000', false, '127.0.0.1', ''])
  assert.equal(writeList.has(ALICE), false)
  assert.throws(() => readSettings({ MEMBERS_MAX: 'many' }), /takes a number/)
  assert.equal(readSettings({ PORT: '4000' }).origin, 'http://127.0.0.1:4000')
})

test('lets anyone save only on a hosted server, and only when told to', () => {
  assert.equal(readSettings(HOSTED).writeList.has(ALICE), false)
  assert.equal(readSettings({ ...HOSTED, ANYONE_CAN_SAVE: 'true' }).writeList.has(ALICE), true)
  assert.throws(() => readSettings({ ANYONE_CAN_SAVE: 'true' }), /only for a server/)
  assert.throws(() => readSettings({ ...HOSTED, ANYONE_CAN_SAVE: 'yes' }), /true or false/)
})

test('refuses an address it can’t sign people in from, or a hosted server with no key', () => {
  for (const url of ['http://strandline.example', 'http://localhost:3000', 'https://strandline.example/app', 'strandline.example']) {
    assert.throws(() => readSettings({ ...HOSTED, PUBLIC_URL: url }), /PUBLIC_URL takes/, url)
  }
  assert.throws(() => readSettings({ PUBLIC_URL: HOSTED.PUBLIC_URL }), /needs OAUTH_PRIVATE_KEY/)
})

test('an iOS app is named by its team and bundle', () => {
  assert.equal(readSettings({}).iosAppId, null)
  assert.equal(readSettings({ IOS_APP_ID: 'ABCDE12345.com.example.app' }).iosAppId, 'ABCDE12345.com.example.app')
  assert.throws(() => readSettings({ IOS_APP_ID: 'com.example.app' }), /team ID/)
})
