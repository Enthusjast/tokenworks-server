import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

// 负责人 2026-12-14：自动电脑操作（CUA）保留、默认关。官方 0.3.0-rc.3 把 ui-cua.enabled 默认改成 true，
// 没写这一项的配置会自动开启，所以学校的 bundle 补丁必须显式关掉；用户自己打开写在配置档里，仍然生效。
test('学校 bundle 补丁显式关掉自动电脑操作', () => {
  const text = readFileSync(join(root, 'tools/build/build-campus.mjs'), 'utf8')
  assert.match(text, /\{ id: 'ui-cua', config: \{ enabled: false \} \}/u,
    'tools/build/build-campus.mjs must keep { id: \'ui-cua\', config: { enabled: false } } in the campus cordis.patch.yml')
})

test('CUA 不在关掉官方插件的名单里（保留开关）', () => {
  const policy = JSON.parse(readFileSync(join(root, 'edition/desktop/distribution-policy.json'), 'utf8'))
  assert.ok(!policy.some(row => ['ui-cua', 'cua-runtime'].includes(row.id)),
    'CUA is kept (owner 2026-12-14): do not disable ui-cua or cua-runtime in distribution-policy.json')
})
