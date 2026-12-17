import test from 'node:test'
import assert from 'node:assert/strict'
const { skillReadiness } = await import('../lib/skill-readiness.js')


const binding = { profileID: 'school', runtimeBaseURL: 'https://models.example.test/v1' }
test('account-only skills follow that account while endpoint authorization remains in the tool', async () => {
  let status = { profileID: 'school', state: 'signed_out', credentialReady: false }
  const ctx = { get: () => ({ status: async () => status }) }
  const requirements = { binding: { profileID: 'school' } }
  assert.equal((await skillReadiness(ctx, requirements)).available, false)
  status = { profileID: 'school', state: 'connected', credentialReady: true }
  assert.equal((await skillReadiness(ctx, requirements)).available, true)
  status = { ...status, profileID: 'other-school' }
  assert.equal((await skillReadiness(ctx, requirements)).available, false)
  status = { profileID: 'school', state: 'authenticated', credentialReady: false }
  assert.equal((await skillReadiness(ctx, requirements)).available, false)
})
test('organization skills follow sign-in and sign-out without requiring a legacy API key', async () => {
  let signedIn = false
  const ctx = {
    get: () => ({ modelAuthorization: async (id, url) => signedIn && id === binding.profileID && url === binding.runtimeBaseURL }),
    credentials: { describe: () => { throw Error('Account-bound skills must not read personal keys') } },
  }
  const requirements = { binding, credential: 'OLD_API_KEY' }
  assert.deepEqual(await skillReadiness(ctx, requirements), { available: false, requirement: 'signInRequired' })
  signedIn = true
  assert.deepEqual(await skillReadiness(ctx, requirements), { available: true, requirement: '' })
  assert.equal((await skillReadiness(ctx, { binding: { ...binding, runtimeBaseURL: 'https://other.example.test/v1' } })).available, false)
  signedIn = false
  assert.equal((await skillReadiness(ctx, requirements)).available, false)
})

test('missing configuration, missing account service and transient failures have distinct feedback', async () => {
  const ctx = { get: () => undefined, credentials: { describe: async () => ({ configured: false }) } }
  assert.equal((await skillReadiness(ctx, { binding })).requirement, 'accountUnavailable')
  assert.equal((await skillReadiness(ctx, { credential: 'PERSONAL_API_KEY' })).requirement, 'serviceRequired')
  assert.equal((await skillReadiness(ctx, {})).available, true)
  ctx.get = () => ({ modelAuthorization: async () => { throw Error('Temporary outage') } })
  assert.equal((await skillReadiness(ctx, { binding })).requirement, 'checkFailed')
})

test('sign-in alone does not enable an unconfigured image capability', async () => {
  let imageReady = false
  const ctx = { get: name => name === 'oidcAccounts' ? { modelAuthorization: async () => true }
    : { images: { list: async () => [{ available: imageReady }] } } }
  assert.equal((await skillReadiness(ctx, { binding, capability: 'image-generation' })).available, false)
  imageReady = true
  assert.equal((await skillReadiness(ctx, { binding, capability: 'image-generation' })).available, true)
})
