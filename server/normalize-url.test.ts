import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeUrl } from './normalize-url.ts'

const cases: [name: string, input: string, expected: string | null][] = [
  ['plain', 'https://example.com/post', 'https://example.com/post'],
  ['http is https', 'http://example.com/post', 'https://example.com/post'],
  ['host case, not path case', 'https://EXAMPLE.com/Post', 'https://example.com/Post'],
  ['leading www', 'https://www.example.com/', 'https://example.com'],
  ['www is the domain itself', 'https://www.com/', 'https://www.com'],
  ['only a leading www', 'https://a.www.example.com', 'https://a.www.example.com'],
  ['default https port', 'https://example.com:443/a', 'https://example.com/a'],
  ['default http port', 'http://example.com:80/a', 'https://example.com/a'],
  ['other port kept', 'http://example.com:8080/a', 'https://example.com:8080/a'],
  ['trailing slash', 'https://example.com/a/', 'https://example.com/a'],
  ['trailing slash before query', 'https://example.com/a/?b=1', 'https://example.com/a?b=1'],
  ['tracking params', 'https://example.com/a?utm_source=x&fbclid=1&gclid=2', 'https://example.com/a'],
  ['tracking param case', 'https://example.com/a?UTM_Source=x', 'https://example.com/a'],
  ['other params, in order', 'https://example.com/?z=1&utm_medium=x&a=2', 'https://example.com?z=1&a=2'],
  ['encoding untouched', 'https://example.com/?q=a%20b+c', 'https://example.com?q=a%20b+c'],
  ['empty query', 'https://example.com/a?', 'https://example.com/a'],
  ['anchor', 'https://example.com/a#section', 'https://example.com/a'],
  ['slash route', 'https://example.com/#/inbox', 'https://example.com#/inbox'],
  ['bang route', 'https://example.com/#!inbox', 'https://example.com#!inbox'],
  ['at uri', 'at://did:plc:abc/app.bsky.feed.post/1', null],
  ['javascript', 'javascript:alert(1)', null],
  ['ftp', 'ftp://example.com/a', null],
  ['not a url', 'example.com', null],
]

for (const [name, input, expected] of cases) {
  test(`normalizeUrl: ${name}`, () => assert.equal(normalizeUrl(input), expected))
}

test('normalizeUrl is idempotent', () => {
  for (const [, , expected] of cases) if (expected) assert.equal(normalizeUrl(expected), expected)
})
