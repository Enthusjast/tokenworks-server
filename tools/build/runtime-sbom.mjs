// 包内的供应链文件（docs/planning/TOKENWORKS-RUNTIME.md §12.2）：SBOM（SPDX 2.3 与 CycloneDX 1.5）、
// 构建出处与第三方声明。四个文件都在核心清单算出之前写进 share/，所以核心清单把它们一并登记。
//
// 硬规则：同样的输入必须产出逐字节相同的文件——不写主机名、运行号、构建机绝对路径、当前时间与随机 UUID，
// 文档命名空间与序列号一律从内容哈希推出；组件一律按名字、版本、路径排序。
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

/** 打包时生成的 share/ 文件（assemble 不再从仓库里复制同名的 THIRD_PARTY_NOTICES.md）。 */
export const GENERATED_SHARE_FILES = Object.freeze([
  'share/SBOM.spdx.json',
  'share/SBOM.cyclonedx.json',
  'share/build-provenance.json',
  'share/THIRD_PARTY_NOTICES.md',
])

const LICENSE_FILE = /^(?:licen[cs]e|copying|licensing)(?:[-._]\S*)?(?:\.(?:md|txt|rst))?$/i
const NOTICE_FILE = /^(?:notice|third[_-]?party[_-]?(?:notices?|licen[cs]es))(?:[-._]\S*)?(?:\.(?:md|txt|rst))?$/i
const MIT_GRANT = /Permission is hereby granted, free of charge/
const SPDX_EXPRESSION = /^[A-Za-z0-9.+-]+(?:\s+(?:AND|OR|WITH)\s+[A-Za-z0-9.+-]+)*$/
const SHA256_HEX = /^[a-f0-9]{64}$/

const sha256 = text => createHash('sha256').update(text).digest('hex')
const posix = path => path.split(sep).join('/')
const byText = (left, right) => (left < right ? -1 : left > right ? 1 : 0)

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** package.json 的 license / licenses 字段 → 一行许可标识。 */
export function licenseId(value) {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  if (value !== null && typeof value === 'object' && typeof value.type === 'string' && value.type.trim().length > 0) return value.type.trim()
  if (Array.isArray(value)) {
    const parts = value.map(licenseId).filter(Boolean)
    if (parts.length > 0) return parts.join(' AND ')
  }
  return null
}

/** 包目录顶层的许可文件（按文件名排序取第一个）。 */
function licenseFileIn(directory) {
  let names
  try { names = readdirSync(directory, { withFileTypes: true }) } catch { return null }
  const file = names.filter(entry => entry.isFile() && LICENSE_FILE.test(entry.name)).map(entry => entry.name).sort(byText)[0]
  return file === undefined ? null : join(directory, file)
}

/** 声明了许可就用声明的；没声明但许可文件里有 MIT 的授权段落就按 MIT 记（只看文件开头，避免读大文件）。 */
function detectLicense(directory, declared) {
  if (declared !== null) return declared
  const file = licenseFileIn(directory)
  if (file === null) return null
  try {
    return MIT_GRANT.test(readFileSync(file, 'utf8').slice(0, 8192)) ? 'MIT' : null
  } catch { return null }
}

/** node_modules 里的包目录（含作用域包与嵌套的 node_modules），按路径排序。 */
function packageDirectories(nodeModules) {
  const found = []
  const visit = modules => {
    let entries
    try { entries = readdirSync(modules, { withFileTypes: true }) } catch { return }
    for (const entry of entries.sort((left, right) => byText(left.name, right.name))) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const children = entry.name.startsWith('@')
        ? readdirSync(join(modules, entry.name), { withFileTypes: true })
          .filter(child => child.isDirectory() && !child.name.startsWith('.'))
          .map(child => join(modules, entry.name, child.name))
        : [join(modules, entry.name)]
      for (const directory of children.sort(byText)) {
        found.push(directory)
        visit(join(directory, 'node_modules'))
      }
    }
  }
  visit(nodeModules)
  return found
}

/** 随包插件自带的声明文件（NOTICE、THIRD_PARTY_NOTICES、LICENSING 之类），相对版本目录的路径。 */
function noticeFiles(nodeModules, stagedRoot) {
  const found = []
  const walk = directory => {
    let entries
    try { entries = readdirSync(directory, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile() && NOTICE_FILE.test(entry.name)) found.push(posix(relative(stagedRoot, path)))
    }
  }
  walk(nodeModules)
  return found.sort(byText)
}

const npmPurl = (name, version) => `pkg:npm/${name.startsWith('@') ? `%40${name.slice(1)}` : name}@${version}`
const npmTarball = (name, version) => `https://registry.npmjs.org/${name}/-/${name.startsWith('@') ? name.split('/')[1] : name}-${version}.tgz`

function firstLine(command, args) {
  try { return execFileSync(command, args, { encoding: 'utf8' }).split('\n')[0].trim() } catch { return null }
}

/** TokenWorks 自己的提交：构建脚本从检出里带过来（TOKENWORKS_COMMIT），否则现算，再否则用 GITHUB_SHA。 */
function tokenworksCommit(repoRoot, env) {
  const candidates = [env.TOKENWORKS_COMMIT]
  try { candidates.push(execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()) } catch { /* 源码快照不是检出 */ }
  candidates.push(env.GITHUB_SHA)
  return candidates.find(value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value)) ?? null
}

/**
 * 收集生成四个文件需要的全部输入（读版本目录、锁文件与工具版本）。
 * @param {{stagedRoot: string, repoRoot: string, version: string, target: string, sourceDateEpoch: number, builtAt: string, env?: NodeJS.ProcessEnv}} options
 */
export function collectSupplyChainInputs({ stagedRoot, repoRoot, version, target, sourceDateEpoch, builtAt, env = process.env }) {
  const lock = readJson(join(repoRoot, 'desktop.lock.json'))
  const browserLock = readJson(join(repoRoot, 'edition/desktop/media-browser.lock.json'))
  const primaryRuntime = readJson(join(stagedRoot, 'runtime/primary-runtime/runtime.json'))
  const dshRuntime = readJson(join(stagedRoot, 'runtime/dsh/desktop-runtime.json'))
  const nodeModules = join(stagedRoot, 'runtime/dsh/node_modules')
  const linuxBrowser = browserLock.linuxX64 ?? {}

  const components = []
  for (const directory of packageDirectories(nodeModules)) {
    const manifestFile = join(directory, 'package.json')
    if (!existsSync(manifestFile)) continue
    let manifest
    try { manifest = readJson(manifestFile) } catch { continue }
    if (typeof manifest.name !== 'string' || typeof manifest.version !== 'string') continue
    const licenseFile = licenseFileIn(directory)
    components.push({
      kind: 'npm',
      name: manifest.name,
      version: manifest.version,
      license: detectLicense(directory, licenseId(manifest.license ?? manifest.licenses)),
      purl: npmPurl(manifest.name, manifest.version),
      download: npmTarball(manifest.name, manifest.version),
      path: posix(relative(stagedRoot, directory)),
      licenseFile: licenseFile === null ? null : posix(relative(stagedRoot, licenseFile)),
    })
  }

  const nodeDirectory = join(stagedRoot, 'runtime/node')
  const nodeLicense = licenseFileIn(nodeDirectory)
  components.push({
    kind: 'binary',
    name: 'node',
    version: lock.node,
    license: detectLicense(nodeDirectory, null),
    purl: `pkg:generic/node@${lock.node}`,
    download: `https://nodejs.org/dist/v${lock.node}/node-v${lock.node}-linux-x64.tar.xz`,
    path: 'runtime/node',
    licenseFile: nodeLicense === null ? null : posix(relative(stagedRoot, nodeLicense)),
    sha256: SHA256_HEX.test(lock.nodeLinuxSHA256 ?? '') ? lock.nodeLinuxSHA256 : null,
  })
  components.push({
    kind: 'binary',
    name: 'chrome-for-testing',
    version: browserLock.version,
    license: null,
    purl: `pkg:generic/chrome-for-testing@${browserLock.version}`,
    download: typeof linuxBrowser.url === 'string' ? linuxBrowser.url : null,
    path: 'media-browser',
    licenseFile: null,
    sha256: SHA256_HEX.test(linuxBrowser.sha256 ?? '') ? linuxBrowser.sha256 : null,
  })
  const primaryVersion = primaryRuntime.desktopVersion ?? dshRuntime.release?.version ?? lock.version
  components.push({
    kind: 'binary',
    name: 'deepseek-primary-runtime',
    version: primaryVersion,
    license: null,
    purl: `pkg:generic/deepseek-primary-runtime@${primaryVersion}`,
    download: null,
    path: 'runtime/primary-runtime',
    licenseFile: null,
    sha256: SHA256_HEX.test(primaryRuntime.payloadDigest ?? '') ? primaryRuntime.payloadDigest : null,
  })
  for (const [name, packageVersion] of Object.entries(primaryRuntime.pythonPackages ?? {}).sort(byText)) {
    components.push({
      kind: 'pypi',
      name,
      version: packageVersion,
      license: null,
      purl: `pkg:pypi/${name}@${packageVersion}`,
      download: `https://pypi.org/project/${name}/${packageVersion}/`,
      path: 'runtime/primary-runtime/dependencies/python',
      licenseFile: null,
    })
  }
  components.sort((left, right) => byText(`${left.name}\u0000${left.version}\u0000${left.path}`, `${right.name}\u0000${right.version}\u0000${right.path}`))

  return {
    version,
    target,
    sourceDateEpoch,
    builtAt,
    tokenworksCommit: tokenworksCommit(repoRoot, env),
    lock,
    browser: { version: browserLock.version, sha256: linuxBrowser.sha256 ?? null, executable: linuxBrowser.executable ?? null },
    primaryRuntime: {
      payloadDigest: primaryRuntime.payloadDigest ?? null,
      python: primaryRuntime.python ?? null,
      node: primaryRuntime.node ?? null,
      pnpm: primaryRuntime.pnpm ?? null,
      pythonPackages: primaryRuntime.pythonPackages ?? {},
    },
    components,
    notices: noticeFiles(nodeModules, stagedRoot),
    tools: { tar: firstLine('tar', ['--version']), zstd: firstLine('zstd', ['--version']), node: process.version },
    runner: { os: process.platform, arch: process.arch, image: typeof env.ImageOS === 'string' && env.ImageOS.length > 0 ? env.ImageOS : null },
  }
}

const spdxId = component => `SPDXRef-Package-${component.name.replace(/[^A-Za-z0-9.-]+/g, '-')}-${sha256(`${component.name}\u0000${component.version}\u0000${component.path}`).slice(0, 12)}`
const purlRef = purl => ({ referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: purl })

/** SPDX 2.3 文档。 */
export function buildSpdx(inputs) {
  const rootId = 'SPDXRef-Package-tokenworks-runtime'
  const packages = [{
    SPDXID: rootId,
    name: 'tokenworks-runtime',
    versionInfo: inputs.version,
    downloadLocation: 'NOASSERTION',
    licenseConcluded: 'NOASSERTION',
    licenseDeclared: 'NOASSERTION',
    supplier: 'NOASSERTION',
    filesAnalyzed: false,
    externalRefs: [purlRef(`pkg:generic/tokenworks-runtime@${inputs.version}`)],
  }]
  const relationships = [{ spdxElementId: 'SPDXRef-DOCUMENT', relationshipType: 'DESCRIBES', relatedSpdxElement: rootId }]
  for (const component of inputs.components) {
    const id = spdxId(component)
    const expression = component.license !== null && SPDX_EXPRESSION.test(component.license) ? component.license : 'NOASSERTION'
    const entry = {
      SPDXID: id,
      name: component.name,
      versionInfo: component.version,
      downloadLocation: component.download ?? 'NOASSERTION',
      licenseConcluded: expression,
      licenseDeclared: expression,
      supplier: 'NOASSERTION',
      filesAnalyzed: false,
      externalRefs: [purlRef(component.purl)],
    }
    if (component.license !== null && expression === 'NOASSERTION') entry.licenseComments = component.license
    if (component.sha256) entry.checksums = [{ algorithm: 'SHA256', checksumValue: component.sha256 }]
    packages.push(entry)
    relationships.push({ spdxElementId: rootId, relationshipType: component.kind === 'binary' ? 'CONTAINS' : 'DEPENDS_ON', relatedSpdxElement: id })
  }
  const digest = sha256(JSON.stringify({ packages, relationships })).slice(0, 32)
  return {
    spdxVersion: 'SPDX-2.3',
    dataLicense: 'CC0-1.0',
    SPDXID: 'SPDXRef-DOCUMENT',
    name: `tokenworks-runtime-${inputs.version}-${inputs.target}`,
    documentNamespace: `https://spdx.org/spdxdocs/tokenworks-runtime-${inputs.version}-${inputs.target}-${digest}`,
    creationInfo: { created: inputs.builtAt, creators: ['Tool: tokenworks-build-runtime'] },
    packages,
    relationships,
  }
}

function uuidFromHash(text) {
  const bytes = createHash('sha256').update(text).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function cyclonedxLicenses(license) {
  if (license === null) return undefined
  return [{ license: SPDX_EXPRESSION.test(license) && !license.includes(' ') ? { id: license } : { name: license } }]
}

/** CycloneDX 1.5 文档。 */
export function buildCycloneDx(inputs) {
  const components = inputs.components.map(component => {
    const entry = {
      type: component.kind === 'binary' ? 'application' : 'library',
      'bom-ref': component.purl,
      name: component.name,
      version: component.version,
      purl: component.purl,
    }
    const licenses = cyclonedxLicenses(component.license)
    if (licenses !== undefined) entry.licenses = licenses
    if (component.sha256) entry.hashes = [{ alg: 'SHA-256', content: component.sha256 }]
    return entry
  })
  const rootPurl = `pkg:generic/tokenworks-runtime@${inputs.version}`
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${uuidFromHash(JSON.stringify(components))}`,
    version: 1,
    metadata: {
      timestamp: inputs.builtAt,
      tools: [{ vendor: 'TokenWorks', name: 'tokenworks-build-runtime' }],
      component: { type: 'application', 'bom-ref': rootPurl, name: 'tokenworks-runtime', version: inputs.version, purl: rootPurl },
    },
    components,
  }
}

/** share/build-provenance.json：输入、工具与 Runner，不含主机名与绝对路径。 */
export function buildProvenance(inputs) {
  return {
    schemaVersion: 1,
    version: inputs.version,
    target: inputs.target,
    sourceDateEpoch: inputs.sourceDateEpoch,
    builtAt: inputs.builtAt,
    tokenworks: { commit: inputs.tokenworksCommit },
    dsh: { repository: inputs.lock.repository, commit: inputs.lock.commit, version: inputs.lock.version },
    node: { version: inputs.lock.node, sha256: inputs.lock.nodeLinuxSHA256 },
    pnpm: { version: inputs.lock.pnpm, integrity: inputs.lock.pnpmIntegrity },
    browser: { version: inputs.browser.version, sha256: inputs.browser.sha256, executable: inputs.browser.executable },
    primaryRuntime: {
      payloadDigest: inputs.primaryRuntime.payloadDigest,
      python: inputs.primaryRuntime.python,
      node: inputs.primaryRuntime.node,
      pnpm: inputs.primaryRuntime.pnpm,
      pythonPackages: inputs.primaryRuntime.pythonPackages,
    },
    tools: inputs.tools,
    runner: inputs.runner,
  }
}

/** share/THIRD_PARTY_NOTICES.md：按许可证分组的组件，以及随包插件自带的声明文件。 */
export function buildThirdPartyNotices(inputs) {
  const groups = new Map()
  for (const component of inputs.components) {
    const license = component.license ?? '未声明许可'
    if (!groups.has(license)) groups.set(license, [])
    groups.get(license).push(component)
  }
  const lines = [
    '# 第三方组件声明',
    '',
    `本文件由 tools/build/runtime-sbom.mjs 在打包时生成（TokenWorks Runtime ${inputs.version}，${inputs.target}）。`,
    '机器可读的组件清单在同目录的 `SBOM.spdx.json` 与 `SBOM.cyclonedx.json`。',
    '',
    `## 随包的第三方组件（${inputs.components.length} 个）`,
    '',
  ]
  for (const license of [...groups.keys()].sort(byText)) {
    lines.push(`### ${license}`, '')
    for (const component of groups.get(license)) {
      const where = component.licenseFile === null ? `目录 \`${component.path}\`` : `许可文件 \`${component.licenseFile}\``
      lines.push(`- \`${component.name}@${component.version}\` — ${where}`)
    }
    lines.push('')
  }
  lines.push(`## 随包插件自带的声明文件（${inputs.notices.length} 个）`, '')
  for (const path of inputs.notices) lines.push(`- \`${path}\``)
  lines.push('')
  return lines.join('\n')
}

/** 写四个文件（都在 share/ 下，核心清单随后把它们一并登记）。 */
export function writeSupplyChainFiles(stagedRoot, inputs) {
  const share = join(stagedRoot, 'share')
  writeFileSync(join(share, 'SBOM.spdx.json'), `${JSON.stringify(buildSpdx(inputs), null, 2)}\n`)
  writeFileSync(join(share, 'SBOM.cyclonedx.json'), `${JSON.stringify(buildCycloneDx(inputs), null, 2)}\n`)
  writeFileSync(join(share, 'build-provenance.json'), `${JSON.stringify(buildProvenance(inputs), null, 2)}\n`)
  writeFileSync(join(share, 'THIRD_PARTY_NOTICES.md'), buildThirdPartyNotices(inputs))
}
