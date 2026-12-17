import assert from 'node:assert/strict'
import test from 'node:test'
import { assertUsableApiKey, INVALID_CREDENTIAL_CODE } from '../src/host/provider/api-key.js'

class LlmError extends Error {
  constructor(message, code) { super(message); this.code = code }
}

test('a usable key comes back trimmed', () => {
  assert.equal(assertUsableApiKey('  sk-abc_123  \n', 'pkg', 'REF', LlmError), 'sk-abc_123')
})

test('a blank key is refused as an invalid credential naming its source', () => {
  assert.throws(() => assertUsableApiKey(' \t ', 'pkg', 'REF', LlmError), error => {
    assert.ok(error instanceof LlmError)
    assert.equal(error.code, INVALID_CREDENTIAL_CODE)
    assert.match(error.message, /^pkg: the API key resolved from REF is blank/)
    return true
  })
})

test('a key with characters no header can carry is refused without echoing it', () => {
  for (const key of ['sk-ab cd', 'sk-密钥', 'sk-éx']) {
    assert.throws(() => assertUsableApiKey(key, 'pkg', 'REF', LlmError), error => {
      assert.equal(error.code, INVALID_CREDENTIAL_CODE)
      assert.match(error.message, /contains characters no HTTP header can carry/)
      assert.ok(!error.message.includes(key.trim()))
      return true
    })
  }
})
