// 无头 Runtime 的 profile 名门控与覆盖层（docs/planning/TOKENWORKS-RUNTIME.md §5.2、§5.3）。
// 门控改的是上游补丁：profile 名为 `tokenworks` 时三行判断的取值要对，遥测两行与 base 的 desktopPlatform 不动。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PROFILE_NAME } from '../../edition/runtime/cli/lib/paths.mjs'

const patch = readFileSync(new URL('../../edition/desktop/deepseek.patch', import.meta.url), 'utf8').split('\n')
const inventory = readFileSync(new URL('../../edition/desktop/PATCH-INVENTORY.md', import.meta.url), 'utf8')
const overlay = readFileSync(new URL('../../edition/runtime/runtime.patch.yml', import.meta.url), 'utf8')
const added = patch.filter(line => line.startsWith('+') && !line.startsWith('+++'))
const removed = patch.filter(line => line.startsWith('-') && !line.startsWith('---'))
const GATE = "ctx.get('profileContext')?.name"

test('the three profile-name gates admit the tokenworks profile and keep every other condition', () => {
  const gates = added.filter(line => line.includes(GATE))
  assert.equal(gates.length, 3, 'exactly three gates may be widened')
  for (const line of gates) assert.match(line, /\['desktop', 'tokenworks'\]\.includes\(ctx\.get\('profileContext'\)\?\.name\)/)
  // 缺 primary runtime 的 profile 仍然停用 workspace-dependencies，Office 技能仍然只在有 primary runtime 时指向随包 Python。
  assert.equal(gates.filter(line => line.includes("|| !process.env.DSH_PRIMARY_RUNTIME")).length, 1)
  assert.equal(gates.filter(line => line.includes("&& process.env.DSH_PRIMARY_RUNTIME")).length, 1)
  // 被替换的三行是官方原来的「等于 desktop」判断；遥测两行和 base 的 desktopPlatform 不在补丁里。
  assert.deepEqual(removed.filter(line => line.includes(GATE)).map(line => line.trim()).sort(), [
    '-      disabled: !!js "ctx.get(\'profileContext\')?.name !== \'desktop\' || !process.env.DSH_PRIMARY_RUNTIME"',
    '-      disabled: !!js "ctx.get(\'profileContext\')?.name !== \'desktop\'"',
    '-        pythonEnvironment: !!js "ctx.get(\'profileContext\')?.name === \'desktop\' && process.env.DSH_PRIMARY_RUNTIME ? \'workspace-dependencies\' : \'user\'"',
  ].sort())
  assert.equal(added.filter(line => line.includes('desktopPlatform')).length, 0)
})

test('the patch inventory registers the gating group', () => {
  assert.match(inventory, /\| P32 \| 无头 Runtime 的 profile 名门控 \|/)
  assert.match(inventory, /### P32 无头 Runtime 的 profile 名门控（本校）/)
})

test('the runtime overlay switches school login to the paste web backend and leaves plugin authoring at the desktop default', () => {
  assert.equal(PROFILE_NAME, 'tokenworks')
  assert.notEqual(PROFILE_NAME, 'desktop', '`desktop` is a reserved CLI profile name')
  // 2026-12-21 起不再固定 allowPluginAuthoring：WebUI 的「添加插件」和 Agent 创建插件按桌面端默认开放，
  // 可在通用设置里关闭。覆盖层里只剩学校登录这一条。
  assert.deepEqual(overlay.match(/^- id: .*$/gm), ['- id: enterprise-oidc'])
  for (const line of ['backend: web', 'uiMode: models-only', 'manageProductBrand: false', '  - https://id.ustc.edu.cn', '    paste: true']) {
    assert.ok(overlay.includes(line), `覆盖层缺少：${line}`)
  }
  // 覆盖层替换整行 config：桌面端的键不能再出现，否则 web 后端会读到不认识的字段（注释里提到它们不算）。
  const settings = overlay.split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n')
  assert.equal(/openExternal|desktopServices/.test(settings), false)
  assert.equal(/tokenworks-desktop|allowPluginAuthoring/.test(settings), false, '覆盖层不能再固定插件 authoring 的开关')
})
