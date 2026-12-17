// The release check has no official runtime installed, so this compares the lists directly.
// distribution-policy.test.mjs proves the overlay wins over saved preferences in the new-base build.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const policy = JSON.parse(readFileSync(new URL('../../edition/desktop/distribution-policy.json', import.meta.url), 'utf8'))

// 0.2.109（EduWork 核心 aa05070a，标签 eduwork-core-0.2.109）的 dsh-host/distribution-policy.mjs 关掉的条目。
// 旧底座已不再检出，这里留一份定稿的清单：新底座至少要关掉同样这些。
const RELEASE_0_2_109 = Object.freeze([
  'session-telemetry-otel', 'session-log-deepseek',
  'plugin-package-inventory-deepseek', 'desktop-product-telemetry', 'product-analytics',
  'ui-message-feedback', 'message-feedback', 'command-feedback', 'ui-settings-session-log',
  'deepseek-account', 'account-controller', 'ui-settings-account',
  'eduwork-native-reveal',
])

test('new-base opt-outs cover every entry the EduWork-based release disables', () => {
  const required = RELEASE_0_2_109
  assert.ok(required.includes('session-telemetry-otel'))
  const disabled = new Set(policy.filter(entry => entry.disabled === true).map(entry => entry.id))
  assert.deepEqual([...new Set(required)].filter(id => !disabled.has(id)), [])
  assert.ok(disabled.has('web-search-deepseek'))
  assert.equal(policy.every(entry => entry.disabled === true), true)
})
