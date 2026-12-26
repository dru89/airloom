import assert from 'node:assert/strict'
import { test } from 'node:test'
import { didDocumentUrl, parseDidDocument } from './identity.ts'

const DID = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const doc = {
  id: DID,
  alsoKnownAs: ['https://example.com', 'at://Alice.example'],
  service: [
    { id: '#other', type: 'Other', serviceEndpoint: 'https://other.example' },
    { id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.example/' },
  ],
}

test('finds the document for each DID method', () => {
  assert.equal(didDocumentUrl(DID), `https://plc.directory/${DID}`)
  assert.equal(didDocumentUrl('did:web:example.com'), 'https://example.com/.well-known/did.json')
  assert.throws(() => didDocumentUrl('did:web:example.com:users:alice'))
  assert.throws(() => didDocumentUrl('did:key:z6Mk'))
})

test('reads the PDS and claimed handle', () => {
  assert.deepEqual(parseDidDocument(DID, doc), { pdsUrl: 'https://pds.example', claimedHandle: 'alice.example' })
  assert.equal(parseDidDocument(DID, { ...doc, alsoKnownAs: ['at://not a handle'] }).claimedHandle, null)
})

test('rejects a document for another DID or without a PDS', () => {
  assert.throws(() => parseDidDocument('did:plc:other', doc), /wrong id/)
  assert.throws(() => parseDidDocument(DID, { ...doc, service: [] }), /no PDS/)
  assert.throws(() => parseDidDocument(DID, null))
})
