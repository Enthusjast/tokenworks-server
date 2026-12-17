#!/usr/bin/env node
// 词元工坊的检查和测试清单，只在这里维护一份。CI（.gitlab-ci.yml）、tools/Check-Campus.ps1、提交前检查（AGENTS.md）
// 都调用本脚本，不再各自手列测试文件。新增测试时改下面的清单；新增随包插件只改 edition/distribution.json 的 plugins。
//
//   node tools/checks.mjs list [组]          列出各组的检查项
//   node tools/checks.mjs run repo           不需要构建：回执与来源审计、发布文档、tools 测试、自研插件单测（CI 的 check、提交前）
//   node tools/checks.mjs run nightly        nightly 发版前的检查（check:nightly）
//   node tools/checks.mjs run runtime [--runtime <runtime 树>]   无头 Runtime：命令与更新源单测、随包插件冒烟、命令往返（Build-Runtime.sh）
//   node tools/checks.mjs run campus [--upstream <官方检出> --campus <校园构建目录>] [--fast]
//                                            需要官方检出和校园构建：插件行为测试与运行时探针（Check-Campus.ps1、Linux 合并请求检查）。
//                                            不给目录时取本检出上一次构建写的 .local/desktop-build.json。
//                                            --fast 只跑测试，跳过界面与运行时探针（它们要打包出的 Electron、浏览器和 Python）。
//   任一组都可加 --only <文字>：只跑名称里含这段文字的项（排查单项时用；环境变量照样按顺序累加）。
//
// 遇到第一个失败就停止并以非零退出，与原先 CI 和 Check-Campus.ps1 逐条 throw 的行为相同。
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bundledPlugins, pluginDirectory, readDistribution } from './build/plugin-registry.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const isWindows = process.platform === 'win32'
const npm = isWindows ? 'npm.cmd' : 'npm'

// tools/ 下不需要构建就能跑的测试。需要官方检出或校园构建的放在 campus 组。
const TOOL_TESTS = [
  'tools/test/build-modules.test.mjs',
  'tools/test/pinned-node.test.mjs',
  'tools/test/release-archive.test.mjs',
  'tools/test/release-build-scripts.test.mjs',
  'tools/test/shared-files.test.mjs',
  'tools/test/shared-atomic-write.test.mjs',
  'tools/test/shared-product-agent.test.mjs',
  'tools/test/shared-campus.test.mjs',
  'tools/test/shared-typert.test.mjs',
  'tools/test/release-notes.test.mjs',
  'tools/test/desktop-patch.test.mjs',
  'tools/test/source-receipt.test.mjs',
  'tools/test/source-registration.test.mjs',
  'tools/test/signed-test-package.test.mjs',
  'tools/test/developer-test-builds.test.mjs',
  'tools/test/distribution-policy-list.test.mjs',
  'tools/test/migration-tools.test.mjs',
  'tools/test/migration-rules.test.mjs',
  'tools/test/run-isolated-builds.test.mjs',
  'tools/test/memory-hardening.test.mjs',
  'tools/test/ci-tools-site-hardening.test.mjs',
  'tools/test/electron-pin.test.mjs',
  'tools/test/literature-studio-export-mermaid.test.mjs',
  'tools/test/oidc-remote-browser-hardening.test.mjs',
  'tools/test/test-package-archive.test.mjs',
  'tools/test/upload-release-immutable.test.mjs',
  'tools/test/verify-published-downloads.test.mjs',
  'tools/test/sign-content.test.mjs',
  'tools/test/nightly-skip.test.mjs',
  'tools/test/version-scheme.test.mjs',
  'tools/test/probe-responses-gateway.test.mjs',
  'tools/test/plugin-dsh-range.test.mjs',
  'tools/test/plugin-registry.test.mjs',
  'tools/test/preset-persona.test.mjs',
  'tools/test/probe-host-compat.test.mjs',
  'tools/test/school-mail-constants.test.mjs',
  'tools/test/check-runtime-patch-inputs.test.mjs',
  'tools/test/vendored-patches.test.mjs',
  'tools/test/cua-rebrand.test.mjs',
  'tools/test/docs-only-change.test.mjs',
  'tools/test/desktop-update-source.test.mjs',
  'tools/test/runtime-cli.test.mjs',
  'tools/test/runtime-gating.test.mjs',
  'tools/test/runtime-update.test.mjs',
]

// 插件自己的单测，从随包插件清单（edition/distribution.json 的 plugins，见 tools/build/plugin-registry.mjs）生成：
// tests.group 为 repo 的在 repo 组跑（各插件自己的 npm test）；repo 和 campus 两种都在 campus 组的校园构建环境里再全部跑一遍
// （递归收集 test/ 下的 *.test.mjs，含 bootstrap 依赖 react 的 test/dom/）。
// needsBuild：要从校园构建或官方检出里解析 @deepseek-ai/* 等包，只能在 campus 组跑。
// campus 组的环境变量是累加的：带 tests.env 的排在最后，免得变量带给别的插件。workbench-native 的导入测试用
// EDUWORK_TEST_RUNTIME 找官方运行时（prepare-desktop-dev.mjs 在仓库根目录建的 node_modules），没有就跳过。
const PLUGINS = bundledPlugins(readDistribution(root))
  .filter(row => row.tests.group === 'repo' || row.tests.group === 'campus')
  .map(row => ({
    name: pluginDirectory(row),
    needsBuild: row.tests.group === 'campus',
    release: row.tests.release,
    env: row.tests.env && Object.fromEntries(Object.entries(row.tests.env).map(([key, path]) => [key, resolve(root, path)])),
  }))
  .sort((a, b) => Number(Boolean(a.env)) - Number(Boolean(b.env)))

const RECEIPT = { name: '生成来源回执（不入库）', command: ['node', 'tools/upstream/refresh-core-receipt.mjs', '.', '--edition', 'tokenworks'] }
const RELEASE_DOCS = { name: '发版文档一致', command: ['node', 'tools/release/check-release-docs.mjs'] }
const RELEASE_NOTES = { name: '发布说明片段', command: ['node', 'tools/release/release-notes.mjs', 'check'] }
const SOURCES = { name: '来源登记', command: ['node', 'tools/upstream/check-sources.mjs', '.'] }
const AUDIT = { name: '来源审计（核对回执）', command: ['node', 'tools/upstream/audit-eduwork-distribution.mjs', '--root', '.', '--edition', 'tokenworks', '--verify-receipt'] }

function pluginTestFiles(plugin, { recursive }) {
  const directory = join(root, 'edition/plugins', plugin, 'test')
  const files = []
  const walk = folder => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name)
      if (entry.isDirectory()) { if (recursive) walk(path) } else if (entry.name.endsWith('.test.mjs')) files.push(relative(root, path))
    }
  }
  walk(directory)
  if (files.length === 0) throw Error(`${plugin} 没有单测文件，拒绝不带范围地运行 node --test`)
  return files.sort()
}

/** repo 组里的插件单测：有 test 脚本就用它（保留各自的参数，如 remote 的串行），否则直接 node --test。 */
function pluginRepoStep(plugin) {
  const manifest = JSON.parse(readFileSync(join(root, 'edition/plugins', plugin, 'package.json'), 'utf8'))
  const command = manifest.scripts?.test
    ? [npm, '--prefix', `edition/plugins/${plugin}`, 'test']
    : ['node', '--test', ...pluginTestFiles(plugin, { recursive: false })]
  return { name: `插件单测：${plugin}`, command }
}

const groups = {
  repo: () => [
    RECEIPT,
    RELEASE_DOCS,
    RELEASE_NOTES,
    { name: 'tools 测试', command: ['node', '--test', ...TOOL_TESTS] },
    // 用假的 npm.cmd、pnpm.cmd 驱动 Build-Desktop.ps1，只在 Windows 上有意义。
    { name: '校园构建失败时输出包日志', platform: 'win32', command: ['node', '--test', 'tools/test/build-desktop-campus-logs.test.mjs'] },
    // 跳转表测试要调用服务器上的 bash 同步脚本和 python3 校验器，Windows 开发机上没有 python。
    { name: '更新源跳转表', platform: ['linux', 'darwin'], command: ['node', '--test', 'tools/test/update-map.test.mjs'] },
    SOURCES,
    // 构建期补丁（tools/build/vendored-patches.mjs）的哈希钉与锚点：原来要到 check:campus 的构建阶段才暴露（!266）。
    { name: '构建期补丁的哈希钉与锚点', command: ['node', 'tools/build/check-runtime-patch-inputs.mjs'] },
    ...PLUGINS.filter(plugin => !plugin.needsBuild).map(plugin => pluginRepoStep(plugin.name)),
    { name: '桌宠凭据存储', command: ['node', '--test', 'edition/plugins/dsh-desktop-pet/test/secure-storage.test.mjs'] },
    // 回执在第一步按检出的文件生成，这里核对到现在文件没有变。
    AUDIT,
  ],

  nightly: () => [
    RECEIPT,
    RELEASE_DOCS,
    RELEASE_NOTES,
    SOURCES,
    AUDIT,
    { name: '更新源与跳转表', command: ['node', '--test', 'tools/test/desktop-update-source.test.mjs', 'tools/test/update-map.test.mjs'] },
    { name: '软件更新、记忆与工作区技能', command: ['node', '--test',
      ...pluginTestFiles('tokenworks-desktop', { recursive: false }).filter(file => /\/software-update-[^/]*\.test\.mjs$/.test(file)),
      'edition/plugins/tokenworks-desktop/test/memory-remember-model.test.mjs',
      'edition/plugins/tokenworks-desktop/test/workspace-skills-model.test.mjs',
      'edition/plugins/dsh-skill-control/test/workspace-approval.test.js'] },
  ],

  // 无头 Runtime（docs/planning/TOKENWORKS-RUNTIME.md §14.2）：单测在 repo 组也跑，这里再跑两条要打包产物的探针。
  runtime: context => [
    { name: 'Runtime 命令、更新源与门控', command: ['node', '--test', 'tools/test/runtime-cli.test.mjs', 'tools/test/runtime-update.test.mjs', 'tools/test/runtime-gating.test.mjs'] },
    { name: '随包插件冒烟（纯 Node）', probe: true, command: ['node', 'tools/probes/smoke-runtime.mjs', context.runtime] },
    { name: 'tokenworks 命令往返', probe: true, command: ['node', 'tools/probes/probe-runtime-cli.mjs', context.runtime] },
  ],

  // 顺序和环境变量与原 Check-Campus.ps1 相同：env 是累加的，后面的步骤看得到前面设过的变量。
  campus: context => {
    const { upstream, campus, binaries } = context
    const test = (name, files, extra = {}) => ({ name, command: ['node', '--test', ...files], ...extra })
    const probe = (file, args, name, extra = {}) => ({ name, probe: true, command: ['node', `tools/probes/${file}`, ...args], ...extra })
    // 慢的运行时探针：同一台机器、同一份编译好的官方源码、同样复用的包构建和同样的脚本上通过过，就不再跑（见 reuseKey）。
    // 随包插件的配置在 edition/distribution.json 的 plugins（R3），与打包脚本一起算进键；Remotion 的构建期补丁也算进去
    // （新增补丁文件时在这里加上）。
    const reusable = (file, args, name, extra = {}) => probe(file, args, name, { ...extra, reuse: { file, builds: ['dsh-knowledge-studio'],
      scripts: ['probes/probe-host-compat.mjs', 'build/build-campus.mjs', 'build/plugin-registry.mjs', '../edition/distribution.json', 'build/build-studio.mjs', 'build/prepare-studio-resources.mjs', 'build/vendored-patches.mjs',
        '../edition/plugins/dsh-knowledge-studio/packages/artifact-services/patches/01-remotion-renderer-loopback-v1.patch'] } })
    const dir = (...parts) => join('edition/plugins', ...parts)
    const filesIn = (folders, pattern) => folders.flatMap(folder => readdirSync(join(root, folder), { withFileTypes: true })
      .filter(entry => entry.isFile() && pattern.test(entry.name)).map(entry => join(folder, entry.name))).sort()
    const mjs = /\.test\.mjs$/, mjsOrJs = /\.test\.(mjs|js)$/
    return [
      test('来源回执与审计', ['tools/test/source-receipt.test.mjs']),
      test('分发隐私与测试包签名策略', ['tools/test/distribution-policy.test.mjs', 'tools/test/signed-test-package.test.mjs',
        'tools/test/source-registration.test.mjs', 'tools/test/desktop-login-copy.test.mjs']),
      { name: '统一身份认证插件自检', command: [npm, '--prefix', dir('dsh-oidc'), 'run', 'check'] },
      ...PLUGINS.map(plugin => test(`校园行为测试：${plugin.name}`, pluginTestFiles(plugin.name, { recursive: true }),
        // tests.release 为 false 的（models）不在原 Check-Campus.ps1 的循环里：签名正式版的检查项不因本清单而增加，
        // 新增的只在非正式构建里跑。
        { ...(plugin.release === false ? { release: false } : {}), ...(plugin.env ? { env: plugin.env } : {}) })),
      test('邮件助手设置页的新邮件提醒开关', ['tools/test/mail-defaults-settings.test.mjs'], { release: false }),
      test('旧版数据导入安全', ['tools/test/import-legacy-data.test.mjs']),
      { name: '学校安装包更新器演练', probe: true, electron: 'probes/probe-school-updater.mjs' },
      { name: '学校差分更新演练', probe: true, electron: 'probes/probe-school-differential.mjs' },
      test('随包依赖完整性', ['tools/test/edition-vendor-packages.test.mjs']),
      test('顺带一问的工具限制', ['tools/test/btw-runtime.test.mjs']),
      probe('probe-btw-runtime.mjs', [campus], '顺带一问与官方工具运行时'),
      test('归档设置', ['tools/test/archive-runtime.test.mjs']),
      probe('probe-archive-runtime.mjs', [campus], '归档与官方运行时'),
      test('回退清理', ['tools/test/rewind-runtime.test.mjs']),
      test('回退文件恢复', ['tools/test/rewind-recovery.test.mjs'], { env: { TOKENWORKS_REWIND_PACKAGE: join(campus, 'node_modules/dsh-rewind-plugin') } }),
      probe('probe-rewind-runtime.mjs', [campus], '回退与官方运行时'),
      test('请求并发与导入的上限', [dir('dsh-request-concurrency/test/concurrency.test.mjs')], { env: { EDUWORK_TEST_RUNTIME: root } }),
      probe('probe-subagent-defaults.mjs', [campus], '子代理容量与已存偏好'),
      test('浏览器与搜索策略', filesIn([dir('dsh-tool-browser/test')], mjsOrJs)),
      probe('probe-browser-runtime.mjs', [campus], '浏览器与官方运行时'),
      test('个人技能文件安全与生命周期', filesIn([dir('dsh-skill-manager/test')], mjs)),
      probe('probe-skill-manager-runtime.mjs', [campus], '个人技能与官方运行时'),
      probe('probe-workbench-runtime.mjs', [campus], '旧版导入与官方 Host'),
      test('技能启用与能力生命周期', filesIn([dir('dsh-skill-settings/test'), dir('dsh-skill-control/test')], mjsOrJs)),
      probe('probe-skill-policy-runtime.mjs', [campus, upstream], '随包技能策略与官方运行时'),
      test('活动摘要隐私与生命周期', filesIn([dir('dsh-activity-insights/test')], mjs)),
      probe('probe-activity-runtime.mjs', [campus], '活动摘要与官方运行时'),
      test('组件元数据、来源与生命周期', filesIn([dir('dsh-component-inventory/test'), dir('dsh-client-ui-component-inventory/test')], mjs)),
      probe('probe-component-inventory.mjs', [campus, upstream], '组件清单与官方运行时'),
      { name: '「关于」页渲染、重试与反馈', probe: true, env: { TOKENWORKS_TEST_BROWSER: binaries.browser },
        command: ['node', dir('dsh-client-ui-component-inventory/test/about-browser.mjs')] },
      test('生成交付物的路径校验', [dir('dsh-tool-artifact-publish/test/core.test.js')]),
      probe('probe-deliverables-runtime.mjs', ['--runtime', campus, '--upstream', upstream, '--output', join(tmpdir(), `tokenworks-deliverables-${randomUUID().replaceAll('-', '')}`)], '生成交付物与官方运行时'),
      test('桌宠与通知行为', filesIn([dir('dsh-desktop-pet/test')], mjs)),
      probe('probe-pet-runtime.mjs', [campus], '桌宠与官方运行时'),
      probe('probe-wechat-runtime.mjs', [campus], '微信与官方运行时'),
      test('微信即时设置与草稿保留', ['tools/test/wechat-settings.test.mjs']),
      probe('probe-literature-runtime.mjs', [campus], '文献与官方运行时'),
      test('图像适配器行为', [dir('dsh-media-openai/test/media.test.js'), dir('dsh-media-openai/test/image-output.test.js'), dir('dsh-media-openai/test/image-edit.test.js')],
        { env: { DSH_OFFICE_PYTHON: binaries.python } }),
      { name: '托管的图片缩放', probe: true, command: [binaries.python, '-I', dir('dsh-media-openai/test/image_resize_test.py')] },
      test('共享图像与语音服务', [dir('dsh-media-openai/test/shared.integration.test.js')], { env: { EDUWORK_TEST_RUNTIME: campus } }),
      probe('probe-image-runtime.mjs', [campus, upstream], '图像与官方运行时'),
      reusable('probe-studio-runtime.mjs', [campus, upstream], '知识工作室与官方运行时', { env: { DSH_OFFICE_NODE: binaries.node } }),
      test('媒体渲染器回环', ['tools/test/remotion-renderer-runtime.test.mjs'], { env: { TOKENWORKS_TEST_MEDIA_PACKAGE: join(campus, 'node_modules/@eduwork/dsh-artifact-services') } }),
      test('媒体浏览器完整性', ['tools/test/media-browser.test.mjs']),
      reusable('probe-media-runtime.mjs', [campus, upstream], '随包媒体渲染'),
    ]
  },
}

/** 与官方 apps/desktop/scripts/desktop-build-paths.mjs 相同的目标名；Windows 只打 x64。 */
function desktopTarget() {
  if (process.env.TOKENWORKS_DESKTOP_TARGET) return process.env.TOKENWORKS_DESKTOP_TARGET
  if (isWindows) return 'win-x64'
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  return process.platform === 'darwin' ? `mac-${arch}` : `linux-${arch}`
}

/** 打包出的 Electron、随包 Python 和 Node、媒体浏览器：<官方检出>/apps/desktop/.desktop-build/targets/<目标>/。 */
function desktopBinaries(upstream, campus) {
  const target = desktopTarget()
  const desktop = join(upstream, 'apps/desktop')
  const targetRoot = join(desktop, '.desktop-build/targets', target)
  const mac = target.startsWith('mac-'), linux = target.startsWith('linux-')
  // 打包另行解压锁定的 Electron；没有时退回开发用的 npm 包。
  const electronIn = base => mac ? join(base, 'Electron.app/Contents/MacOS/Electron') : join(base, linux ? 'electron' : 'electron.exe')
  let electron = electronIn(join(targetRoot, 'electron'))
  if (!existsSync(electron)) electron = electronIn(join(desktop, 'node_modules/electron/dist'))
  const runtime = join(targetRoot, 'runtime/primary-runtime')
  const unix = mac || linux
  // 与组件清单报告的 media/browser 名字相同（dsh-component-inventory/lib/product-inventory.js）。Mac 的浏览器是应用包，
  // 不进运行时目录，校园构建把它放在 <校园构建>/media-browser（tools/build/build-campus.mjs，打包后在应用的 Resources/media-browser）。
  const browserRoot = mac ? join(campus, 'media-browser') : join(campus, 'node_modules/@eduwork/dsh-artifact-services/media/browser')
  return {
    target,
    electron,
    python: join(runtime, unix ? 'dependencies/python/bin/python3' : 'dependencies/python/python.exe'),
    node: join(runtime, unix ? 'dependencies/node/bin/node' : 'dependencies/node/bin/node.exe'),
    browser: mac ? join(browserRoot, `chrome-mac-${target.slice(4)}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`)
      : linux ? join(browserRoot, 'chrome-linux64/chrome') : join(browserRoot, 'chrome-win64/chrome.exe'),
  }
}

/**
 * Mac 的媒体浏览器是应用包，打包时放到应用的 Resources/media-browser；产品代码从
 * Resources/app.asar.unpacked/dsh/node_modules/@eduwork/<包> 往上 5 级去找（dsh-artifact-services 的 runtime.js、
 * dsh-component-inventory 的 product-inventory.js）。校园构建目录相当于其中的 dsh，比打包后少 app.asar.unpacked/dsh 两级，
 * 浏览器在 <校园构建>/media-browser（tools/build/build-campus.mjs）。这里在 <校园构建>/../../media-browser 建一个指过去的链接，
 * 补成打包后的相对位置，探针照常从产品代码的位置找到浏览器。只在构建目录里建，不碰产品代码和探针。
 */
function macMediaBrowserLayout(campus) {
  const browser = join(campus, 'media-browser')
  if (!existsSync(browser)) return
  const link = resolve(campus, '..', '..', 'media-browser')
  if (existsSync(link) && realpathSync(link) === realpathSync(browser)) return
  rmSync(link, { force: true, recursive: false })
  symlinkSync(browser, link, 'dir')
}

function parseOptions(args) {
  const options = { fast: false, only: null }
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === '--fast') options.fast = true
    else if (arg === '--upstream' || arg === '--campus' || arg === '--runtime') options[arg.slice(2)] = resolve(args[++index] ?? '')
    else if (arg === '--only') options.only = args[++index] ?? ''
    else throw Error(`未知参数：${arg}`)
  }
  return options
}

/**
 * 没给 --upstream / --campus 时用本检出上一次构建的记录（.local/desktop-build.json，Build-Desktop.ps1 和 Build-Desktop.sh 都写），
 * 与 Check-Campus.ps1 相同：目录取记录里的，构建用的 Node 和 pnpm 放到 PATH 前面。Mac 上不必重新构建就能单独跑校园组。
 */
function campusContext(options) {
  let toolPath = []
  if (!options.upstream || !options.campus) {
    const file = join(root, '.local/desktop-build.json')
    if (!existsSync(file)) throw Error('campus 组需要 --upstream <官方检出> 和 --campus <校园构建目录>，或者先在本检出构建一次（写 .local/desktop-build.json）')
    const record = JSON.parse(readFileSync(file, 'utf8'))
    options.upstream ??= resolve(record.upstream)
    options.campus ??= resolve(record.campus)
    toolPath = [record.node, record.pnpm].filter(Boolean).map(file => dirname(file))
    console.log(`campus 检查目录取自 ${relative(root, file)}：${options.upstream}、${options.campus}`)
    // 构建是从源码快照（.local/src-*）做的，测试要从快照解析的官方包（prepare-desktop-dev.mjs 链到快照的 node_modules）
    // 只在快照里有。交给快照里的本脚本，检查的就是构建时的那份代码；要检查之后改过的代码请重新构建。
    const source = record.source && resolve(record.source)
    if (source && source !== root && existsSync(join(source, 'tools/checks.mjs'))) return { delegate: source, toolPath, upstream: options.upstream, campus: options.campus }
  }
  return { upstream: options.upstream, campus: options.campus, toolPath, binaries: desktopBinaries(options.upstream, options.campus) }
}

/** 没给 --runtime 时用本检出上一次构建的记录（.local/runtime-build.json，Build-Runtime.sh 写）。 */
function runtimeContext(options) {
  if (!options.runtime) {
    const file = join(root, '.local/runtime-build.json')
    if (!existsSync(file)) throw Error('runtime 组需要 --runtime <runtime 树>，或者先在本检出构建一次（写 .local/runtime-build.json）')
    options.runtime = resolve(JSON.parse(readFileSync(file, 'utf8')).runtime)
    console.log(`runtime 检查目录取自 ${relative(root, file)}：${options.runtime}`)
  }
  return { runtime: options.runtime }
}

function steps(group, context) {
  if (!Object.hasOwn(groups, group)) throw Error(`没有这个组：${group}（可选 ${Object.keys(groups).join('、')}）`)
  return groups[group](context)
}

function skipReason(step, options) {
  const platforms = [step.platform ?? []].flat()
  if (platforms.length && !platforms.includes(process.platform)) return `只在 ${platforms.join('、')} 上运行`
  if (step.probe && options.fast) return '--fast 跳过探针'
  if (step.release === false && process.env.TOKENWORKS_RELEASE === '1') return '签名正式版不跑'
  if (options.only !== null && !step.name.includes(options.only)) return '不在 --only 范围内'
  return null
}

/**
 * 只用于合并请求检查（Build-Desktop.ps1 -OfficialBuildCache 设 TOKENWORKS_PROBE_CACHE 和 TOKENWORKS_OFFICIAL_BUILD_KEY）：
 * 由编译好的官方源码、Node 版本、复用的包构建（缓存条目按内容命名）和探针及打包脚本的哈希算出键，
 * 本机用同一个键通过过的探针跳过。拿不到完整的键（变量没设、包构建不是缓存条目）就照常跑、不留记录。
 */
function reuseKey(step, context, env) {
  const cache = env.TOKENWORKS_PROBE_CACHE, buildKey = env.TOKENWORKS_OFFICIAL_BUILD_KEY
  if (!step.reuse || !cache || !buildKey) return null
  const parts = [buildKey, process.version]
  const record = JSON.parse(readFileSync(join(context.campus, '.build/builds.json'), 'utf8'))
  for (const id of step.reuse.builds) {
    const entry = record[id]?.dir ? record[id].dir.split(/[\\/]/).filter(Boolean).at(-1) : ''
    if (!entry.startsWith(`${id}-`) || !/^[0-9a-f]{20}$/.test(entry.slice(id.length + 1))) return null
    parts.push(entry)
  }
  // 检查项和顺序如今在本文件里，与 Check-Campus.ps1 一起算进键。
  for (const script of [`probes/${step.reuse.file}`, 'Check-Campus.ps1', 'checks.mjs', ...step.reuse.scripts]) {
    parts.push(`${script}=${createHash('sha256').update(readFileSync(join(root, 'tools', script))).digest('hex')}`)
  }
  const key = createHash('sha256').update(parts.join('\n')).digest('hex')
  return { key, marker: join(cache, `${step.reuse.file}-${key.slice(0, 20)}`), cache }
}

function rememberPass(step, reuse) {
  mkdirSync(reuse.cache, { recursive: true })
  writeFileSync(reuse.marker, `${reuse.key}\n`)
  // 每个探针留最近的 4 条记录。
  readdirSync(reuse.cache).filter(name => name.startsWith(`${step.reuse.file}-`))
    .map(name => ({ path: join(reuse.cache, name), time: statSync(join(reuse.cache, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time).slice(4).forEach(old => rmSync(old.path, { force: true }))
}

function run(group, options, args) {
  const context = group === 'campus' ? campusContext(options) : group === 'runtime' ? runtimeContext(options) : {}
  const env = { ...process.env }
  const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH'
  if (context.delegate) {
    console.log(`交给源码快照里的检查清单：${context.delegate}`)
    env[pathKey] = [...context.toolPath, env[pathKey] ?? ''].join(delimiter)
    const passed = args.filter((arg, index) => arg !== '--upstream' && arg !== '--campus' && args[index - 1] !== '--upstream' && args[index - 1] !== '--campus')
    const result = spawnSync(process.execPath, [join(context.delegate, 'tools/checks.mjs'), 'run', 'campus', '--upstream', context.upstream, '--campus', context.campus, ...passed],
      { cwd: context.delegate, env, stdio: 'inherit' })
    if (result.error) throw result.error
    process.exit(result.status ?? 1)
  }
  if (group === 'campus') {
    // 原 Check-Campus.ps1 开头设置的变量，后面所有步骤共用。
    // Windows 上环境变量名不分大小写，复制出来的对象里键名是 Path：沿用原来的键（pathKey），否则会多出一个只有 .bin 的 PATH，
    // 子进程连 node 都找不到（!277 的 Windows check:campus，spawnSync node ENOENT）。
    Object.assign(env, {
      TOKENWORKS_UPSTREAM_ROOT: context.upstream,
      DSH_OIDC_PACKAGE_ROOT: join(context.campus, 'node_modules/@eduwork/dsh-oidc'),
      [pathKey]: [join(context.upstream, 'node_modules/.bin'), ...context.toolPath, env[pathKey] ?? ''].join(delimiter),
    })
    if (context.binaries.target.startsWith('mac-')) macMediaBrowserLayout(context.campus)
    console.log(`campus 检查目标：${context.binaries.target}（fast=${options.fast}）`)
  }
  const list = steps(group, context)
  for (const [index, step] of list.entries()) {
    const label = `[${index + 1}/${list.length}] ${step.name}`
    // 与原 Check-Campus.ps1 一样，环境变量在跳过的步骤上也照样设上，后面的步骤看到的环境与完整运行时相同。
    if (step.env) Object.assign(env, step.env)
    const skip = skipReason(step, options)
    if (skip) { console.log(`${label}：跳过（${skip}）`); continue }
    const reuse = reuseKey(step, context, env)
    if (reuse && existsSync(reuse.marker) && readFileSync(reuse.marker, 'utf8').trim() === reuse.key) {
      console.log(`${label}：跳过（未变（${reuse.key.slice(0, 12)}），本机先前已通过）`)
      continue
    }
    console.log(`${label}`)
    let result
    if (step.electron) {
      // 用打包出的 Electron 跑更新器演练。与原 Check-Campus.ps1 的 Start-Process -WindowStyle Hidden -Wait 对应：
      // windowsHide 同样以 SW_HIDE 启动（Windows 上不弹窗口）；等进程退出、不设超时（由作业超时兜底），按退出码判定。
      // 原来的输出不进作业日志；这里收下探针的 stdout/stderr，失败时打印出来（探针把错误写在 stderr）。
      const data = join(root, '.local', `update-electron-${randomUUID().replaceAll('-', '')}`)
      // Linux 上未装 SUID 的 chrome-sandbox、Ubuntu 又默认禁止非特权用户命名空间（AppArmor），Electron 一启动就因沙箱退出。
      // 演练只在主进程里跑更新器、不开页面，与 smoke-appimage-launch 的合成验收一样显式关掉沙箱；放在最后，探针按位置读的参数不变。
      const sandbox = process.platform === 'linux' ? ['--no-sandbox'] : []
      result = spawnSync(context.binaries.electron, [join(root, 'tools', step.electron), context.upstream, `--user-data-dir=${data}`, ...sandbox],
        { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
      if (result.status !== 0 && !result.error) {
        process.stdout.write(result.stdout ?? '')
        process.stderr.write(result.stderr ?? '')
        console.error(`探针退出码 ${result.status}${result.signal ? `，信号 ${result.signal}` : ''}`)
      }
    } else {
      const [command, ...args] = step.command
      // npm.cmd 在 Windows 上要经 shell 启动（Node 不直接执行 .cmd）。参数都是仓库内不含空格的相对路径和固定词，
      // 拼成一条命令交给 shell，免得 Node 对「shell + 参数数组」报弃用警告（DEP0190）。
      result = isWindows && command.endsWith('.cmd')
        ? spawnSync([command, ...args].join(' '), { cwd: root, env, stdio: 'inherit', shell: true })
        : spawnSync(command, args, { cwd: root, env, stdio: 'inherit' })
    }
    if (result.error) throw Error(`${step.name}：无法启动（${result.error.message}）`)
    if (result.status !== 0) {
      console.error(`检查失败：${step.name}`)
      process.exit(result.status ?? 1)
    }
    if (reuse) rememberPass(step, reuse)
  }
  console.log(`${group} 组全部通过`)
}

function list(group) {
  const placeholder = { upstream: '<官方检出>', campus: '<校园构建目录>', runtime: '<runtime 树>', binaries: { target: '<目标>', electron: '<Electron>', python: '<python>', node: '<node>', browser: '<浏览器>' } }
  for (const name of group ? [group] : Object.keys(groups)) {
    console.log(`${name}:`)
    for (const step of steps(name, placeholder)) {
      const tags = [step.platform && `仅 ${[step.platform].flat().join('、')}`, step.probe && '探针', step.release === false && '正式版不跑'].filter(Boolean)
      const what = step.electron ? `Electron tools/${step.electron}` : step.command.join(' ')
      console.log(`  - ${step.name}${tags.length ? `（${tags.join('，')}）` : ''}\n      ${what}`)
    }
  }
}

const [action, group, ...rest] = process.argv.slice(2)
try {
  if (action === 'list') list(group)
  else if (action === 'run' && group) run(group, parseOptions(rest), rest)
  else {
    console.error('用法：node tools/checks.mjs list [组] | run <repo|nightly|campus|runtime> [--upstream <目录> --campus <目录>] [--runtime <目录>] [--fast]')
    process.exit(2)
  }
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
