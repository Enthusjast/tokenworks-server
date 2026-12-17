// Boot the shipped school profile without development links or existing credentials.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { desktopIdentity } from '../build/desktop-identity.mjs'
import { checkCuaHelpers } from './check-cua-helpers.mjs'

const script = fileURLToPath(import.meta.url)
const identity = desktopIdentity()
if (process.argv[2] === '--host') {
  const runtime = process.argv[3]
  const product = JSON.parse(await readFile(join(dirname(runtime), 'package.json'), 'utf8'))
  const school = JSON.parse(await readFile(join(runtime, 'node_modules/@ustc/tokenworks-desktop/build.json'), 'utf8'))
  const harness = JSON.parse(await readFile(join(runtime, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8'))
  assert.equal(product.dshDesktopAppId, identity.appId, 'Packaged school application identity')
  assert.equal(product.version, school.version, 'The installed updater must compare the school product version')
  assert.equal(harness.version, school.dshVersion, 'The school package must contain the pinned official runtime')
  const requireRuntime = createRequire(join(runtime, 'package.json'))
  // This service is added by the school profile, not by the official CLI closure.
  await readFile(join(runtime, 'node_modules/@deepseek-ai/dsh-browser-use/package.json'), 'utf8')
  const boot = await import(pathToFileURL(requireRuntime.resolve('@deepseek-ai/dsh-app-boot')))
  const { runProfile } = await import(pathToFileURL(requireRuntime.resolve('@deepseek-ai/dsh/profile-boot')))
  const project = join(process.env.DSH_HOME, 'profiles/desktop')
  boot.initProfile(project, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@ustc/tokenworks-desktop'])
  const policyFile = join(runtime, 'node_modules/@ustc/tokenworks-desktop/distribution-policy.json')
  const policy = JSON.parse(await readFile(policyFile, 'utf8'))
  await writeFile(join(project, 'cordis.patch.yml'), JSON.stringify(policy.map(row => ({id: row.id, disabled: false}))))
  const installAnchor = join(runtime, 'node_modules/@deepseek-ai/dsh/package.json')
  const profile = boot.loadProfileDirectory('dsh', project, installAnchor)
  const app = await runProfile({ environment: boot.loadLayeredEnv('dsh'), profile: 'desktop',
    resolvedProfile: { profile, installAnchor }, patchFiles: [policyFile], args: ['--no-open', '--host', '127.0.0.1', '--port', '0'] })
  try {
    const required = ['tokenworks-desktop', 'enterprise-oidc', 'tokenworks-bootstrap', 'tokenworks-models',
      'tokenworks-usage', 'tokenworks-failure-report', 'tokenworks-skins', 'tokenworks-hero-scenes', 'tokenworks-guide', 'mermaid', 'export-pdf',
      'dsh-mail-assistant', 'tokenworks-mail-guard', 'tokenworks-tool-search', 'eduwork-workbench-native',
      'literature', 'literature-dblp', 'literature-arxiv', 'tool-literature',
      'dsh-artifact-services', 'dsh-knowledge-studio', 'media-openai', 'eduwork-annotation', 'michengai-btw', 'ui-workspace-archive-manager', 'dsh-rewind-plugin',
      'eduwork-desktop-services', 'eduwork-plugin-notifications', 'eduwork-desktop-pet', 'dsh-wechat', 'eduwork-concurrency',
      'browser-use', 'tool-browser', 'eduwork-search', 'skill-manager', 'chatecnu-skills', 'activity-insights', 'component-inventory', 'component-inventory-ui', 'eduwork-artifact-publish', 'memories']
    const states = [...app.ctx.loader.entries()].filter(entry => required.some(id => entry.id === `include:${id}`))
      .map(entry => ({ id: entry.id, disabled: entry.disabled, state: entry.fiber?.state,
        missing: entry.fiber ? Object.keys(entry.fiber.inject).filter(name => entry.fiber.ctx.get(name) === undefined) : [] }))
    await writeFile(join(process.env.DSH_HOME, 'plugin-states.json'), JSON.stringify(states, null, 2) + '\n')
    assert.equal(states.length, required.length, 'All bundled school plugins must be present')
    assert.ok(![...app.ctx.loader.entries()].some(entry => entry.id === 'include:eduwork-remote-access'), 'The retired remote access plugin must not be bundled')
    assert.equal(app.ctx.get('remoteDevices'), undefined, 'Disabled remote access must not start a service')
    // 工作台背景槽位是叠加式的：官方鲸鱼不关掉就会和科大场景叠在一起（distribution-policy.json）。
    assert.equal([...app.ctx.loader.entries()].find(entry => entry.id === 'ui-brand-official' || entry.id.endsWith(':ui-brand-official'))?.disabled, true,
      'The official whale background must be disabled so the USTC hero scenes do not stack on it')
    assert.equal(app.ctx.settings.describe().find(row => row.ns === 'subagent').value.maxActiveSubagents, 2,
      'A fresh school profile must retain the previous default of two active subagents')
    assert.ok(states.every(entry => !entry.disabled && entry.state === 2), 'School plugins must activate in the shipped profile')
    // The memory plugin keeps its records in the official JSON storage: the desktop does not ship dsh-storage-sqlite.
    assert.ok(![...app.ctx.loader.entries()].some(entry => entry.id === 'include:local-memory-sqlite'),
      'The memory plugin must not mount its own SQLite storage in the school profile')
    assert.equal(typeof app.ctx.get('localMemories')?.importData, 'function', 'Local memory must be available for the 0.2.109 import')
    for (const {id} of policy) {
      const entry = [...app.ctx.loader.entries()].find(row => row.id === `include:${id}`)
      if (entry) assert.equal(entry.disabled, true, `Distribution opt-out must override saved preferences: ${id}`)
    }
    const skills = await app.ctx.skills.list()
    for (const name of ['tokenworks-help', 'grill-me']) {
      assert.ok(skills.some(skill => skill.name === name && skill.invocation.modelInvocable), `Bundled skill unavailable: ${name}`)
    }
    assert.ok(!skills.some(skill => skill.name === 'cad-drawings'), 'CAD must remain disabled until the user enables it')
    for (const name of ['browser','skill-creator','artifact-documents','artifact-spreadsheets','artifact-presentations','artifact-pdfs','artifact-speech','artifact-video','knowledge-studio']) {
      assert.ok(skills.some(skill=>skill.name===name), `Bundled skill unavailable: ${name}`)
    }
    console.log('CAMPUS_RUNTIME_READY')
  } finally { await app.shutdown.shutdown(0) }
  process.exit()
} else {
  // Windows、Linux 传入解包目录；Mac 传入 <产品名>.app/Contents。
  const application = resolve(process.argv[2])
  const windows = process.platform === 'win32', mac = process.platform === 'darwin'
  const resources = join(application, mac ? 'Resources' : 'resources')
  const executable = mac ? join(application, 'MacOS', identity.productName) : join(application, windows ? `${identity.productName}.exe` : identity.executable)
  // 自动电脑操作的原生助手在包里，名字是学校的；Mac 正式版另核对公证票据（check-cua-helpers.mjs）。
  const helpers = checkCuaHelpers(resources, { signed: process.env.TOKENWORKS_RELEASE === '1' })
  if (helpers.length) console.log(`Computer Use helpers: ${helpers.join(', ')}`)
  const local = tmpdir()
  const home = await mkdtemp(join(local, 'tokenworks-campus-smoke-'))
  const primaryRuntime = join(resources, 'runtime/primary-runtime')
  try {
    const { stdout } = await promisify(execFile)(executable,
      ['--expose-internals', script, '--host', join(resources, 'app.asar/dsh')], {
        cwd: home, windowsHide: true, timeout: 90000,
        env: { ...process.env, NODE_OPTIONS: '', ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home,
          DSH_OFFICE_NODE: join(primaryRuntime, 'dependencies/node/bin', windows ? 'node.exe' : 'node'),
          DSH_OFFICE_PYTHON: join(primaryRuntime, 'dependencies/python', windows ? 'python.exe' : 'bin/python3') },
      })
    assert.ok(stdout.includes('CAMPUS_RUNTIME_READY'), 'School runtime readiness was not reported')
  } catch (error) {
    // Child output includes a temporary local web token; only plugin state is suitable for diagnostics.
    const states = await readFile(join(home, 'plugin-states.json'), 'utf8').catch(failure => {
      if (failure.code === 'ENOENT') return 'Host failed before reporting plugin states'
      throw failure
    })
    console.error(states)
    throw Error(`Campus runtime smoke failed (${error.code ?? error.name}); isolated data retained at ${home}`)
  }
  assert.equal(dirname(resolve(home)), local)
  await rm(home, { recursive: true })
  console.log('Packaged campus profile: all required school plugins active, controlled bundled skills available and CAD disabled by default; signed configuration loaded without development links or prior login.')
}
