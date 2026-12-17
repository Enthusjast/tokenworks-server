import assert from 'node:assert/strict'
import test from 'node:test'
import { WebOidcBackend } from '../src/host/oidc.js'

test('signing keys are cached, refetched on an unknown kid and after the TTL', async () => {
  let now = 0, calls = 0, kids = ['a']
  const backend = {
    signingKeys: new Map(), now: () => now,
    fetch: async () => { calls++; return new Response(JSON.stringify({ keys: kids.map(kid => ({ kid })) }), { headers: { 'content-type': 'application/json' } }) },
  }
  const jwks = (options) => WebOidcBackend.prototype.jwks.call(backend, { jwksURI: 'https://id.example.edu/jwks' }, options)
  assert.deepEqual((await jwks()).map(key => key.kid), ['a'])
  await jwks({ kid: 'a' })
  assert.equal(calls, 1)
  kids = ['a', 'b']
  assert.deepEqual((await jwks({ kid: 'b' })).map(key => key.kid), ['a', 'b'])
  assert.equal(calls, 2)
  now += 60 * 60 * 1000
  await jwks({ kid: 'a' })
  assert.equal(calls, 3)
})
