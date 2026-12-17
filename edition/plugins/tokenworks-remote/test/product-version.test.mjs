import test from 'node:test'
import assert from 'node:assert/strict'
import { productVersion } from '../lib/product-version.js'

test('the desktop version comes from the product the shell sets, as a plain number the relay accepts', () => {
  assert.equal(productVersion({ TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks/0.2.206' }), '0.2.206')
  assert.equal(productVersion({ TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks/0.2.205-test.20261128.8' }), '0.2.205')
  // 旧底座的变量不再读。
  assert.equal(productVersion({ EDUWORK_USER_AGENT_PRODUCT: 'EduWork/0.2.109' }), '0.0.0')
  assert.equal(productVersion({ TOKENWORKS_PRODUCT_VERSION: '0.2.207+build.4', TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks/0.2.206' }), '0.2.207')
})

test('an unreadable version is 0.0.0, never the plugin package version', () => {
  assert.equal(productVersion({}), '0.0.0')
  assert.equal(productVersion({ npm_package_version: '0.0.0-dev' }), '0.0.0')
  assert.equal(productVersion({ TOKENWORKS_USER_AGENT_PRODUCT: 'Other/1.0.0' }), '0.0.0')
  assert.equal(productVersion({ TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks/latest' }), '0.0.0')
})

test('issuer requests carry the product User-Agent, so the school can gate remote by version', async () => {
  const { productAgent } = await import('../lib/product-version.js')
  const { Issuer } = await import('../lib/issuer.js')
  assert.equal(productAgent({ TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks/0.2.205-test.20261130.780.38908' }), 'TokenWorks/0.2.205-test.20261130.780.38908')
  assert.equal(productAgent({ TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks/0.2.206 (evil)' }), undefined)
  assert.equal(productAgent({}), undefined)

  const seen = []
  const authorizedFetch = async (url, init) => { seen.push(init.headers); return new Response('{}', { status: 200 }) }
  await new Issuer({ bootstrapUrl: 'https://id.example.edu/ai/api/v1/bootstrap', authorizedFetch, userAgent: 'TokenWorks/0.2.206' }).remote()
  assert.equal(seen[0]['user-agent'], 'TokenWorks/0.2.206')
  assert.equal(seen[0].accept, 'application/json')
  await new Issuer({ bootstrapUrl: 'https://id.example.edu/ai/api/v1/bootstrap', authorizedFetch, userAgent: undefined }).remote()
  assert.equal('user-agent' in seen[1], false)
})
