// Build the in-box campus packages from maintained source and the pinned official toolchain.
import { desktopUpdateConfig } from './desktop-identity.mjs'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve, join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'tsdown'
// DSH 0.3 replaced the js-yaml entryListSchema with parseEntryYaml; a !!js scalar still becomes { __jsExpr }.
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { bundlePatchFiles, evaluatePluginCompatibility, pluginCompatibilityWarning } from '@deepseek-ai/dsh-app-boot'
import sharp from 'sharp'
import { installVendorPackage } from '../upstream/edition-vendor-packages.mjs'
import { copyStudioDependencies, stageStudio, studioBuildEnvironment } from './build-studio.mjs'
import { runIsolatedBuilds } from './run-isolated-builds.mjs'
import { applyBuildPatchSet, patchSet } from './vendored-patches.mjs'
import { buildDesktopPet } from './build-desktop-pet.mjs'
import { prepareMediaBrowser, prepareLocalTranscription } from './prepare-studio-resources.mjs'
import { copyBundledSkills, controlledSkillPlugins } from './bundle-skills.mjs'
import { applyPresetPersona } from './preset-persona.mjs'
import { bundledPlugins, cordisEntry, readDistribution } from './plugin-registry.mjs'
import { writeComponentInventory } from './build-component-inventory.mjs'
import { signCampusMacOS } from './sign-campus-macos.mjs'
import { bundleSharedFiles } from './shared-files.mjs'
import { qualificationSoftwareSource, softwareUpdateSource } from '../../edition/shared/software-update-protocol.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const libc = process.platform === 'linux' ? (process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl') : undefined
const output = resolve(process.argv[2] ?? join(root, '.local/campus'))
const mediaCache = resolve(process.env.TOKENWORKS_MEDIA_CACHE ?? join(root, '.local/downloads/media'))
if (existsSync(output)) throw Error('Use a fresh campus output directory')
mkdirSync(join(output, 'node_modules'), { recursive: true })
const distribution = readDistribution(root)
// 随包插件按打包顺序列在 edition/distribution.json 的 plugins（tools/build/plugin-registry.mjs），配置也在那里；
// 本地记忆的存储与会话索引组合见 edition/desktop/memory.patch.yml。
const entries = bundledPlugins(distribution)
if (!process.env.DSH_OFFICE_PYTHON) throw Error('Build Studio with the official bundled DSH_OFFICE_PYTHON')
let studioBuild = stageStudio(join(root, 'edition/plugins/dsh-knowledge-studio'), output)
// These packages keep their frozen dependency, bundle, license and protocol checks in isolated build roots.
const isolatedBuilds = new Map()
for (const entry of entries.filter(entry => entry.isolatedBuild)) {
  const packageBuild = join(output, '.build', entry.id)
  mkdirSync(packageBuild, { recursive: true })
  for (const child of readdirSync(join(root, entry.source))) {
    if (['node_modules', 'lib', '.tmp', 'coverage', 'artifacts'].includes(child)) continue
    cpSync(join(root, entry.source, child), join(packageBuild, child), { recursive: true })
  }
  isolatedBuilds.set(entry.id, packageBuild)
}
// Merge-request checks (TOKENWORKS_CAMPUS_BUILD_CACHE) reuse a package build that already passed on this machine when
// its staged content, the Node version, the platform and the locked desktop runtime are unchanged. Shipped builds
// never set it. See tools/build/run-isolated-builds.mjs.
const buildCache = process.env.TOKENWORKS_CAMPUS_BUILD_CACHE ? {
  root: resolve(process.env.TOKENWORKS_CAMPUS_BUILD_CACHE),
  salt: JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, libc,
    desktop: createHash('sha256').update(readFileSync(join(root, 'desktop.lock.json'))).digest('hex') }),
} : undefined
const finishedBuilds = await runIsolatedBuilds([
  { id: 'dsh-knowledge-studio', cwd: studioBuild, log: join(output, '.build/studio.log'), env: studioBuildEnvironment(process.env.DSH_OFFICE_PYTHON) },
  ...[...isolatedBuilds].map(([id, cwd]) => ({ id, cwd, log: join(output, '.build', `${id}.log`) })),
], { cache: buildCache })
studioBuild = finishedBuilds.get('dsh-knowledge-studio').dir
for (const id of isolatedBuilds.keys()) isolatedBuilds.set(id, finishedBuilds.get(id).dir)
// Check-Campus reruns one package's check from its build root; a stored build may have moved, a reused one passed
// that same check before.
writeFileSync(join(output, '.build/builds.json'), JSON.stringify(Object.fromEntries(finishedBuilds), null, 2) + '\n')
for (const entry of entries) {
  const source = join(root, entry.source)
  const destination = join(output, 'node_modules', entry.name)
  mkdirSync(destination, { recursive: true })
  const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
  const conflict = evaluatePluginCompatibility(manifest)
  if (conflict) throw Error(pluginCompatibilityWarning(conflict))
  delete manifest.devDependencies
  delete manifest.scripts
  delete manifest.publishConfig
  manifest.private = true
  for (const child of ['locale', 'schema', 'guide', 'assets', 'cordis.patch.yml', 'LICENSE', 'LICENSE-MIT', 'LICENSING.md', 'LICENSING.en.md', 'NOTICE', 'NOTICE.md', 'LOCK.json', 'UPSTREAM.json', 'THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.en.md', 'THIRD_PARTY_LICENSES.txt']) {
    if (existsSync(join(source, child))) cpSync(join(source, child), join(destination, child), { recursive: true })
  }
  // 手机远程的共享包（通道库 Wasm 和伴侣协议）：只带运行用的文件，测试向量和契约用例不进安装包。
  if (entry.id === 'tokenworks-remote') {
    cpSync(join(source, 'vendor'), join(destination, 'vendor'), { recursive: true, filter: path => !/[\\/](vectors|fixtures)([\\/]|$)/.test(path) })
  }
  if (entry.id === 'dsh-artifact-services' || entry.id === 'dsh-knowledge-studio') {
    const built = entry.id === 'dsh-artifact-services' ? join(studioBuild, 'packages/artifact-services') : studioBuild
    for (const child of ['lib', 'skills', 'python', 'contracts', 'templates', 'media', 'cordis.patch.yml', 'THIRD_PARTY_LICENSES.txt']) {
      if (existsSync(join(built, child))) cpSync(join(built, child), join(destination, child), { recursive: true })
    }
    copyStudioDependencies(studioBuild, built, destination)
    if (entry.id === 'dsh-artifact-services') {
      const patches = await applyBuildPatchSet(root, patchSet('@remotion/renderer'), join(destination, 'node_modules'))
      writeFileSync(join(destination, 'runtime-patches.json'), JSON.stringify(patches, null, 2) + '\n')
      // Mac 的浏览器是带框架链接的应用包，不进逐文件登记的运行时目录，由打包放到应用的 Resources/media-browser。
      await prepareMediaBrowser(process.platform === 'darwin' ? join(output, 'media-browser') : join(destination, 'media/browser'), mediaCache)
      await prepareLocalTranscription(join(destination, 'media/transcription'), mediaCache)
    }
  } else if (isolatedBuilds.has(entry.id)) {
    const packageBuild = isolatedBuilds.get(entry.id)
    cpSync(join(packageBuild, 'lib'), join(destination, 'lib'), { recursive: true })
    cpSync(join(source, 'cordis.patch.yml'), join(destination, 'cordis.patch.yml'))
    // The school settings plugin owns this page; the official list slot does not deduplicate equal ids.
    if (entry.id === 'dsh-mail-assistant') delete manifest.dsh.client
    if (entry.id === 'literature') {
      const lock = JSON.parse(readFileSync(join(packageBuild, 'package-lock.json'), 'utf8'))
      for (const [path, pinned] of Object.entries(lock.packages)) {
        if (!path || pinned.dev) continue
        const dependency = join(packageBuild, path)
        if (!existsSync(dependency)) {
          if (pinned.optional && ((pinned.os && !pinned.os.includes(process.platform)) || (pinned.cpu && !pinned.cpu.includes(process.arch)) || (pinned.libc && !pinned.libc.includes(libc)))) continue
          throw Error(`Missing locked literature dependency: ${path}`)
        }
        const installed = JSON.parse(readFileSync(join(dependency, 'package.json'), 'utf8'))
        if (installed.version !== pinned.version || !pinned.integrity) throw Error(`Literature dependency differs from frozen lock: ${path}`)
        // Nested dependencies are already copied with their parent package, including their licenses.
        if (path.slice('node_modules/'.length).includes('/node_modules/')) continue
        cpSync(dependency, join(destination, path), { recursive: true })
      }
    }
  } else if (entry.id === 'enterprise-oidc') {
    cpSync(join(source, 'src/host'), join(destination, 'lib'), { recursive: true })
  } else {
    cpSync(join(source, 'lib'), join(destination, 'lib'), { recursive: true })
    // lib 里转一手 edition/shared/ 的文件换成共享文件本身，并检查插件自包含（tools/build/shared-files.mjs，审计 1215 R4）。
    bundleSharedFiles(destination, join(root, 'edition/shared'))
  }
  if (entry.id === 'eduwork-desktop-pet') await buildDesktopPet(root, destination, distribution)
  if (entry.id === 'tool-browser') {
    const playwright = dirname(fileURLToPath(import.meta.resolve('playwright-core/package.json')))
    const version = JSON.parse(readFileSync(join(playwright, 'package.json'), 'utf8')).version
    if (version !== manifest.peerDependencies['playwright-core']) throw Error('Managed browser Playwright differs from the pinned official runtime')
    cpSync(playwright, join(destination, 'node_modules/playwright-core'), { recursive: true })
  }
  if (entry.id === 'tokenworks-desktop' || entry.id === 'enterprise-oidc' || entry.id === 'tokenworks-mail-guard' || entry.id === 'eduwork-concurrency' || entry.id === 'skill-manager' || entry.id === 'eduwork-workbench-native' || entry.id === 'activity-insights' || entry.id === 'component-inventory-ui' || entry.id === 'tokenworks-hero-scenes') {
    const external = name => name === 'react' || name === 'react-dom' || name.startsWith('react/') || name.startsWith('react-dom/') || name === '@deepseek-ai/dsh-client-ui-primitives' || name === '@deepseek-ai/dsh-client-store'
    await build({
      config: false, entry: { client: join(source, ['enterprise-oidc','activity-insights','component-inventory-ui'].includes(entry.id) ? 'src/client/index.ts' : ['tokenworks-desktop','eduwork-concurrency','skill-manager','eduwork-workbench-native','tokenworks-hero-scenes'].includes(entry.id) ? 'src/client.js' : 'src/client.ts') }, outDir: join(destination, 'lib'),
      format: 'cjs', platform: 'browser', target: 'es2022', dts: false, sourcemap: false, clean: false,
      alias: { '@chatecnu-work/dsh-component-inventory-native/remote': join(root, 'edition/plugins/dsh-component-inventory/lib/typert.remote-client.js') },
      deps: { neverBundle: external, alwaysBundle: name => !external(name) },
      outputOptions: {
        entryFileNames: 'client.js',
        banner: `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory:(require)=>{`,
        footer: 'return module.exports;}});', intro: 'var module={exports:{}};var exports=module.exports;',
      },
    })
  }
  if (entry.id === 'tokenworks-bootstrap') manifest.dsh.client.inject.push('@ustc/tokenworks-desktop')
  for (const vendor of entry.vendorPackages ?? []) {
    await installVendorPackage(vendor, join(destination, 'node_modules', vendor.name))
    manifest.dependencies[vendor.name] = vendor.version
  }
  if (entry.id === 'mermaid' || entry.id === 'export-pdf') {
    writeFileSync(join(destination, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: entry.id, name: entry.name, config: entry.config }] }]) + '\n')
  }
  if (entry.id === 'tokenworks-desktop') {
    cpSync(join(root, 'edition/desktop/distribution-policy.json'), join(destination, 'distribution-policy.json'))
    const brand = join(destination, 'brand')
    mkdirSync(brand)
    cpSync(join(root, 'edition/desktop/windows-version-info.json'), join(brand, 'windows-version-info.json'))
    for (const file of ['icon.ico', 'icon-256.png', 'icon-512.png', 'icon-1024.png']) cpSync(join(root, 'edition/brand', file), join(brand, file))
    for (const [file, width, height, dark] of [
      ['brand', 600, 196, false], ['brand-2x', 1200, 392, false],
      ['brand-dark', 600, 196, true], ['brand-dark-2x', 1200, 392, true],
      ['uninstaller-sidebar', 164, 314, false],
    ]) {
      const mark = await sharp(join(root, 'edition/brand/mark.png')).resize(Math.floor(Math.min(width, height) * 0.75)).png().toBuffer()
      await sharp({ create: { width, height, channels: 4, background: dark ? '#151517' : '#ffffff' } })
        .composite([{ input: mark, gravity: 'centre' }]).png().toFile(join(brand, `${file}.png`))
    }
    copyBundledSkills(root,destination,distribution)
    const publisher = JSON.parse(readFileSync(join(root, 'edition/publisher/publisher-bootstrap.json'), 'utf8'))
    writeFileSync(join(destination, 'publisher-bootstrap.json'), JSON.stringify({ schemaVersion: publisher.schemaVersion, contentUpdates: publisher.contentUpdates }, null, 2) + '\n')
    const lock = JSON.parse(readFileSync(join(root, 'desktop.lock.json'), 'utf8'))
    if (process.env.TOKENWORKS_RELEASE === '1') {
      // 正式版（新底座）：Windows 与 Linux 读这份签名清单源（运行时按平台取 latest-windows-amd64.json 或 latest-linux-x64.json）；
      // macOS 的 electron-updater 源由打包时的 TOKENWORKS_UPDATE_BASE_URL 写入，两者须一致。
      if (process.env.TOKENWORKS_QUALIFICATION_FEED) throw new Error('A school release cannot carry a qualification feed')
      const channel = process.env.TOKENWORKS_IDENTITY === 'nightly' ? 'nightly' : 'stable'
      const {baseURL, publicKey, backupPublicKey, windowsPublisher, distribution} = desktopUpdateConfig(channel)
      if (process.env.TOKENWORKS_UPDATE_BASE_URL !== baseURL) throw new Error('TOKENWORKS_UPDATE_BASE_URL must equal edition/publisher/desktop-updates.json baseURL')
      const manifestURL = `${baseURL}/${channel}/latest-windows-amd64.json`
      softwareUpdateSource({manifestURL, publicKey, backupPublicKey, windowsPublisher, distribution})
      writeFileSync(join(destination, 'software-update-source.json'), JSON.stringify({manifestURL, publicKey, backupPublicKey, windowsPublisher, distribution}))
      writeFileSync(join(destination, 'software-updater.yml'), `updaterCacheDirName: ${distribution}-updater\n`)
    } else if (process.env.TOKENWORKS_QUALIFICATION_FEED) {
      const {manifestURL, publicKey} = JSON.parse(readFileSync(process.env.TOKENWORKS_QUALIFICATION_FEED, 'utf8'))
      qualificationSoftwareSource({manifestURL, publicKey})
      writeFileSync(join(destination, 'software-update-qualification.json'), JSON.stringify({manifestURL, publicKey}))
      writeFileSync(join(destination, 'qualification-updater.yml'), 'updaterCacheDirName: tokenworks-dev-qualification-updater\n')
    }
    writeFileSync(join(destination, 'build.json'), JSON.stringify({ version: process.env.DSH_DESKTOP_BUILD_VERSION ?? lock.productVersion, dshVersion: lock.version }) + '\n')
    cpSync(join(root, 'edition/desktop/memory.patch.yml'), join(destination, 'memory.patch.yml'))
    manifest.dsh = { ...manifest.dsh, bundle: { patch: ['./cordis.patch.yml', './memory.patch.yml'] } }
    manifest.dependencies = Object.fromEntries(entries.filter(item => item !== entry).map(item => [item.name, JSON.parse(readFileSync(join(root, item.source, 'package.json'), 'utf8')).version]))
  }
  writeFileSync(join(destination, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
}
writeComponentInventory(root, output, entries, process.env.DSH_OFFICE_PYTHON)
// 随包第三方插件的学校改动：edition/plugins/<插件>/patches/，按哈希锁定后应用（tools/build/vendored-patches.mjs）。
const btwPatches = await applyBuildPatchSet(root, patchSet('dsh-btw'), join(output, 'node_modules'))
writeFileSync(join(output, 'node_modules/@michengai/dsh-btw/runtime-patches.json'), JSON.stringify(btwPatches, null, 2) + '\n')
const archivePatches = await applyBuildPatchSet(root, patchSet('dsh-archive-manager'), join(output, 'node_modules'))
const rewindPatches = await applyBuildPatchSet(root, patchSet('dsh-rewind'), join(output, 'node_modules'))
writeFileSync(join(output, 'node_modules/dsh-rewind-plugin/runtime-patches.json'), JSON.stringify(rewindPatches, null, 2) + '\n')
writeFileSync(join(output, 'node_modules/@michengai/dsh-archive-manager/runtime-patches.json'), JSON.stringify(archivePatches, null, 2) + '\n')
const patch = [
  { insert: [{ id: 'browser-use', name: '@deepseek-ai/dsh-browser-use' }, { id: 'eduwork-search', name: '@chatecnu-work/dsh-tool-browser/search-auto' }] },
  { id: 'web', config: { searchProvider: 'eduwork-search', fetchProvider: 'http' } },
  // 自动电脑操作保留、默认关（负责人 2026-12-14）。DSH 0.3.0-rc.3 起官方默认开，这里显式写 false；
  // 师生在「插件 → 内置插件配置」打开时写进自己的配置档，那一层在这之后，仍然生效。
  { id: 'ui-cua', config: { enabled: false } },
  { insert: [{id:'eduwork-desktop-services',name:'@eduwork/dsh-desktop-pet/desktop-services'}, {id:'eduwork-plugin-notifications',name:'@eduwork/dsh-desktop-pet/notifications'}] },
  ...distribution.patches.filter(({ id }) => ['agent-default-model', 'session-title-llm', 'llm-deepseek', 'llm-deepseek-account', 'subagent'].includes(id)),
  // 预设 id 从 tw- 改为 ustc-：旧会话记录和已保存的默认值经别名找到新预设。
  { id: 'agent-preset-registry', config: { default: distribution.agentPresetDefaults.default, aliases: distribution.agentPresetAliases } },
  { insert: entries.map(entry => cordisEntry(entry.id === 'dsh-artifact-services' ? { ...entry, name: `${entry.name}/dsh` } : entry)) },
  { insert: ['dblp', 'arxiv', 'tool'].map(part => ({
    id: part === 'tool' ? 'tool-literature' : `literature-${part}`, name: `@eduwork/dsh-literature/${part}`,
  })) },
]
// Keep the official preset's expression nodes and complete plugin composition.
for (const id of ['standard','ptc','cordis']) {
  const source=readFileSync(new URL(import.meta.resolve(`@deepseek-ai/dsh-web-app/presets/${id}.patch.yml`)),'utf8')
  const template=parseEntryYaml(source)[0].insert[0]
  patch.push({id:template.id,config:{...template.config,plugins:controlledSkillPlugins(template.config.plugins)}})
}
for (const preset of distribution.agentPresets) {
  const source = readFileSync(new URL(import.meta.resolve(`@deepseek-ai/dsh-web-app/presets/${preset.base}.patch.yml`)), 'utf8')
  const template = parseEntryYaml(source)[0].insert[0]
  const { base, persona, ...config } = preset
  const plugins = applyPresetPersona(config.plugins ?? template.config.plugins, persona)
  patch.push({ insert: [{ id: `preset-${preset.id}`, name: template.name, config: { ...template.config, ...config, plugins:controlledSkillPlugins(plugins) } }] })
}
writeFileSync(join(output, 'node_modules/@ustc/tokenworks-desktop/cordis.patch.yml'), JSON.stringify(patch, null, 2) + '\n')
for (const entry of entries) {
  const directory = join(output, 'node_modules', entry.name)
  const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
  if (manifest.dsh?.bundle) for (const file of bundlePatchFiles(manifest.dsh.bundle)) {
    if (!existsSync(join(directory, file))) throw Error(`Missing bundled plugin configuration: ${entry.name}/${file}`)
  }
}
// 木兰宽松许可证等文件开头有一个空行。macOS 签名工具用 isbinaryfile 判断文件类型，0x0a 后接中文会被当成 protobuf 读出
// 超大长度而崩溃（在库内部回调里抛出，接不住）。只去掉打包副本开头的空行，许可证正文和源码不变。
for (const entry of readdirSync(join(output, 'node_modules'), { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/^(LICEN[CS]E|COPYING|NOTICE)([.-].*)?$/iu.test(entry.name)) continue
  const file = join(entry.parentPath, entry.name), text = readFileSync(file)
  if (text[0] === 0x0a || text[0] === 0x0d) writeFileSync(file, text.subarray(text.findIndex(byte => byte !== 0x0a && byte !== 0x0d)))
}
// 正式版 Mac 在复制进运行时、登记清单之前签好校园包的原生文件和内置浏览器。
if (process.platform === 'darwin' && process.env.TOKENWORKS_RELEASE === '1') signCampusMacOS(output, process.env.DSH_DESKTOP_MACOS_SIGNING_IDENTITY, root)
writeFileSync(join(output, 'packages.json'), JSON.stringify(entries.map(entry => entry.name), null, 2) + '\n')
console.log(`Bundled ${entries.length} campus packages: ${output}`)
