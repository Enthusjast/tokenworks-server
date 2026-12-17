import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertUsableApiKey } from '../lib/api-key.js'

class LlmError extends Error {
  constructor(message, code) { super(message); this.code = code }
}

test('学校 Key：去掉首尾空白后返回', () => {
  assert.equal(assertUsableApiKey(' sk-x1 \n', 'tokenworks-bootstrap', 'REF', LlmError), 'sk-x1')
})

test('学校 Key：空白或含非法字符时报 INVALID_CREDENTIAL，不回显 Key', () => {
  for (const key of ['  ', 'sk-a b', 'sk-密钥']) {
    assert.throws(() => assertUsableApiKey(key, 'tokenworks-bootstrap', 'REF', LlmError), error => {
      assert.ok(error instanceof LlmError)
      assert.equal(error.code, 'INVALID_CREDENTIAL')
      if (key.trim()) assert.ok(!error.message.includes(key.trim()))
      return true
    })
  }
})

test('不再从 @deepseek-ai/dsh-llm 取 assertUsableApiKey（DSH 0.3 已删除这个导出）', () => {
  const source = readFileSync(new URL('../lib/gateway-route.js', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /\{[^}]*assertUsableApiKey[^}]*\}\]\s*=\s*await Promise\.all/)
})

test('和 dsh-oidc 自带的那份逐字一致', () => {
  const ours = readFileSync(new URL('../lib/api-key.js', import.meta.url), 'utf8')
  const oidc = readFileSync(new URL('../../dsh-oidc/src/host/provider/api-key.js', import.meta.url), 'utf8')
  assert.equal(ours, oidc)
})
