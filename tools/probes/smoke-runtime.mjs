// 无头 Runtime 的随包插件冒烟（docs/planning/TOKENWORKS-RUNTIME.md §14.2）。
//
//   node tools/probes/smoke-runtime.mjs <runtime 树> [--patch <runtime.patch.yml>]
//
// 纯 Node、`env -u DISPLAY`：启动 profile `tokenworks`，沿用 tools/probes/smoke-campus-runtime.mjs 的插件、技能、策略断言，
// 再加 Runtime 自己的三条：profile 名、workspace-dependencies 门控、没有桌面外壳。
// 成功时输出 CAMPUS_RUNTIME_READY。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const args = process.argv.slice(2)
const runtime = resolve(args[0] ?? '')
if (args[0] === undefined) {
  console.error('用法：node tools/probes/smoke-runtime.mjs <runtime 树> [--patch <runtime.patch.yml>]')
  process.exit(2)
}
const patchIndex = args.indexOf('--patch')
const runtimePatch = resolve(patchIndex < 0 ? new URL('../../edition/runtime/runtime.patch.yml', import.meta.url).pathname : args[patchIndex + 1] ?? '')

// 无显示环境：即使调用方带着 DISPLAY 也不认。
delete process.env.DISPLAY
delete process.env.WAYLAND_DISPLAY
delete process.env.TOKENWORKS_DESKTOP_BRIDGE_FD
delete process.env.ELECTRON_RUN_AS_NODE
process.env.DSH_TELEMETRY_DISABLED = '1'

const home = await mkdtemp(join(tmpdir(), 'tokenworks-runtime-smoke-'))
process.env.DSH_HOME = home
// 门控按「有没有 primary runtime」判断，这里给一个空目录，只核对 profile 名这一半。
process.env.DSH_PRIMARY_RUNTIME = join(home, 'primary-runtime')

let states = []
try {
  const requireRuntime = createRequire(join(runtime, 'package.json'))
  const school = JSON.parse(await readFile(join(runtime, 'node_modules/@ustc/tokenworks-desktop/build.json'), 'utf8'))
  const harness = JSON.parse(await readFile(join(runtime, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8'))
  assert.equal(harness.version, school.dshVersion, 'The school package must contain the pinned official runtime')
  // 校园包写进 @deepseek-ai/dsh 的 dependencies，bundle 才能从安装锚点解析到（事实 11）。
  assert.ok(harness.dependencies?.['@ustc/tokenworks-desktop'], 'The campus package must be a dependency of @deepseek-ai/dsh')
  // 这个服务是校园 profile 加的，不是官方 CLI 闭包里的。
  await readFile(join(runtime, 'node_modules/@deepseek-ai/dsh-browser-use/package.json'), 'utf8')
  const boot = await import(pathToFileURL(requireRuntime.resolve('@deepseek-ai/dsh-app-boot')))
  const { runProfile } = await import(pathToFileURL(requireRuntime.resolve('@deepseek-ai/dsh/profile-boot')))
  const project = join(home, 'profiles/tokenworks')
  boot.initProfile(project, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@ustc/tokenworks-desktop'])
  const policyFile = join(runtime, 'node_modules/@ustc/tokenworks-desktop/distribution-policy.json')
  const policy = JSON.parse(await readFile(policyFile, 'utf8'))
  await writeFile(join(project, 'cordis.patch.yml'), JSON.stringify(policy.map(row => ({ id: row.id, disabled: false }))))
  const installAnchor = join(runtime, 'node_modules/@deepseek-ai/dsh/package.json')
  const profile = boot.loadProfileDirectory('dsh', project, installAnchor)
  const app = await runProfile({ environment: boot.loadLayeredEnv('dsh'), profile: 'tokenworks',
    resolvedProfile: { profile, installAnchor }, patchFiles: [policyFile, runtimePatch], args: ['--no-open', '--host', '127.0.0.1', '--port', '0'] })
  try {
    const required = ['tokenworks-desktop', 'enterprise-oidc', 'tokenworks-bootstrap', 'tokenworks-models',
      'tokenworks-usage', 'tokenworks-failure-report', 'tokenworks-skins', 'tokenworks-hero-scenes', 'tokenworks-guide', 'mermaid', 'export-pdf',
      'dsh-mail-assistant', 'uicard', 'tokenworks-qoder', 'tokenworks-tool-search', 'eduwork-workbench-native',
      'tokenworks-session-tree', 'tokenworks-next-turn-ghost', 'tokenworks-codex', 'tokenworks-antigravity',
      'literature', 'literature-dblp', 'literature-arxiv', 'tool-literature',
      'dsh-artifact-services', 'dsh-knowledge-studio', 'media-openai', 'eduwork-annotation', 'michengai-btw', 'ui-workspace-archive-manager', 'dsh-rewind-plugin',
      'eduwork-desktop-services', 'eduwork-plugin-notifications', 'eduwork-desktop-pet', 'dsh-wechat', 'eduwork-concurrency',
      'browser-use', 'tool-browser', 'eduwork-search', 'skill-manager', 'chatecnu-skills', 'activity-insights', 'component-inventory', 'component-inventory-ui', 'eduwork-artifact-publish', 'memories']
    states = [...app.ctx.loader.entries()].filter(entry => required.some(id => entry.id === `include:${id}`))
      .map(entry => ({ id: entry.id, disabled: entry.disabled, state: entry.fiber?.state,
        missing: entry.fiber ? Object.keys(entry.fiber.inject).filter(name => entry.fiber.ctx.get(name) === undefined) : [] }))
    assert.equal(states.length, required.length, 'All bundled school plugins must be present')
    assert.equal([...app.ctx.loader.entries()].find(entry => entry.id === 'include:ui-workspace')?.disabled, true,
      'The session tree replaces the official workspace list')
    assert.ok(![...app.ctx.loader.entries()].some(entry => entry.id === 'include:eduwork-remote-access'), 'The retired remote access plugin must not be bundled')
    assert.equal(app.ctx.get('remoteDevices'), undefined, 'Disabled remote access must not start a service')
    // 工作台背景槽位是叠加式的：官方鲸鱼不关掉就会和科大场景叠在一起（distribution-policy.json）。
    assert.equal([...app.ctx.loader.entries()].find(entry => entry.id === 'ui-brand-official' || entry.id.endsWith(':ui-brand-official'))?.disabled, true,
      'The official whale background must be disabled so the USTC hero scenes do not stack on it')
    assert.equal(app.ctx.settings.describe().find(row => row.ns === 'subagent').value.maxActiveSubagents, 2,
      'A fresh school profile must retain the previous default of two active subagents')
    assert.ok(states.every(entry => !entry.disabled && entry.state === 2), 'School plugins must activate in the shipped profile')
    // 记忆插件把记录放在官方 JSON 存储里：桌面端不带 dsh-storage-sqlite。
    assert.ok(![...app.ctx.loader.entries()].some(entry => entry.id === 'include:local-memory-sqlite'),
      'The memory plugin must not mount its own SQLite storage in the school profile')
    assert.equal(typeof app.ctx.get('localMemories')?.importData, 'function', 'Local memory must be available for the 0.2.109 import')
    for (const { id } of policy) {
      const entry = [...app.ctx.loader.entries()].find(row => row.id === `include:${id}`)
      if (entry) assert.equal(entry.disabled, true, `Distribution opt-out must override saved preferences: ${id}`)
    }
    const skills = await app.ctx.skills.list()
    for (const name of ['tokenworks-help', 'grill-me']) {
      assert.ok(skills.some(skill => skill.name === name && skill.invocation.modelInvocable), `Bundled skill unavailable: ${name}`)
    }
    assert.ok(!skills.some(skill => skill.name === 'cad-drawings'), 'CAD must remain disabled until the user enables it')
    for (const name of ['browser', 'skill-creator', 'artifact-documents', 'artifact-spreadsheets', 'artifact-presentations', 'artifact-pdfs', 'artifact-speech', 'artifact-video', 'knowledge-studio']) {
      assert.ok(skills.some(skill => skill.name === name), `Bundled skill unavailable: ${name}`)
    }

    // —— Runtime 自己的三条 ——
    assert.equal(app.ctx.get('profileContext')?.name, 'tokenworks', 'The headless Runtime boots its own profile name')
    const dependencies = [...app.ctx.loader.entries()].find(entry => entry.id === 'include:workspace-dependencies')
    assert.equal(dependencies?.disabled, false, 'workspace-dependencies must be enabled for the tokenworks profile (deepseek.patch P32)')
    assert.equal(typeof app.ctx.get('oidcAccounts')?.completeLogin, 'function', 'The paste callback method must be exposed by the web backend')
    const desktop = app.ctx.get('desktopServices')
    assert.equal(typeof desktop?.canConfirm === 'function' ? desktop.canConfirm() : false, false, 'There must be no desktop bridge in the Runtime')
    // 2026-12-21 起放开：WebUI 的「添加插件」和 Agent 创建插件按桌面端默认开放（可在通用设置里关闭）。
    assert.equal(app.ctx.get('pluginAuthoringPolicy')?.allowed(), true, 'Plugin authoring must be open in the Runtime')

    console.log('CAMPUS_RUNTIME_READY')
  } finally { await app.shutdown.shutdown(0) }
  await rm(home, { recursive: true, force: true })
  process.exit()
} catch (error) {
  // 失败时只给插件状态，不给可能带 token 的输出。
  console.error(JSON.stringify(states, null, 2))
  console.error(error)
  console.error(`Runtime smoke failed; isolated data retained at ${home}`)
  process.exit(1)
}
