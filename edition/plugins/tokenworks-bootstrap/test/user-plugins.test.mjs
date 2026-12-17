// 错误上报里用户自装插件的条目名不外发：统一成 user-plugin。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { serviceReason, diagnosticEvents } from '../lib/error-report.js'
import { bundledPackageNames, userEntryIds } from '../lib/user-plugins.js'

test('用户自装包的条目：装在用户目录、不是随包的包', () => {
  const bundles = [
    { name: '@ustc/tokenworks-desktop', installed: true, availability: 'profile', rows: [{ entryId: 'tokenworks-desktop' }] },
    { name: '@eduwork/dsh-mail', installed: true, availability: 'profile', rows: [{ entryId: 'dsh-mail-assistant' }] },
    { name: 'my-secret-project-plugin', installed: true, availability: 'profile', rows: [{ entryId: 'my-secret-project' }, { entryId: 'second' }, { entryId: 5 }] },
    { name: 'official-builtin', installed: true, availability: 'builtin', rows: [{ entryId: 'web' }] },
    { name: 'not-installed', installed: false, availability: 'profile', rows: [{ entryId: 'ghost' }] },
    null,
  ]
  assert.deepEqual([...userEntryIds(bundles, new Set(['@ustc/tokenworks-desktop', '@eduwork/dsh-mail']))].sort(), ['my-secret-project', 'second'])
  assert.deepEqual([...userEntryIds(undefined)], [])
})

test('随包包名取自校园元包；读不到时为空集', async () => {
  assert.deepEqual([...await bundledPackageNames(() => { throw new Error('not installed') })], [])
  assert.deepEqual([...await bundledPackageNames(() => '/nonexistent/package.json')], [])
})

test('上报原因里自装插件记成 user-plugin，随包条目名照留', () => {
  const users = new Set(['my-secret-project', 'second'])
  assert.equal(serviceReason('sessionController', [], ['my-secret-project.TypeError', 'workspace.EPERM'], users),
    'sessionController:self:user-plugin.TypeError/workspace.EPERM')
  // 两个自装插件同一种失败只记一次。
  assert.equal(serviceReason('sessionController', [], ['my-secret-project.TypeError', 'second.TypeError'], users), 'sessionController:self:user-plugin.TypeError')
  // 不知道哪些是自装的（插件管理器不在）：与以前一样。
  assert.equal(serviceReason('sessionController', [], ['my-secret-project.TypeError']), 'sessionController:self:my-secret-project.TypeError')
  const line = JSON.stringify({ time: '2026-11-25T01:00:00.000Z', version: '0.2.206', pid: 7, event: 'service-unavailable', service: 'sessionController', missing: [], failed: ['my-secret-project.TypeError'] })
  const reasons = diagnosticEvents(line, '', null, users).events.map(event => event.reason)
  assert.deepEqual(reasons, ['sessionController:self:user-plugin.TypeError'])
  assert.ok(!JSON.stringify(reasons).includes('secret'))
})
