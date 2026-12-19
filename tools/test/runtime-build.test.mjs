// 构建脚本的可导入部分（tools/build/*.mjs）：确定性归档参数、权限归一、组件划分、SBOM 与构建出处。
// 端到端只在很小的合成树上跑一次打包（核心包不含组件路径、组件包只含自己的路径、两次打包逐字节相同）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normaliseMode, normaliseTreeModes, sourceDateEpoch, tarArguments } from '../build/build-runtime.mjs'
import { CORE_RESERVED, buildComponentsDocument, componentArchiveName, componentPresence, isRelativePath, loadComponentPlan, parseComponentPlan, partitionEntries, pathsOverlap } from '../build/runtime-components.mjs'
import { buildCycloneDx, buildProvenance, buildSpdx, buildThirdPartyNotices, collectSupplyChainInputs, licenseId } from '../build/runtime-sbom.mjs'
import { verifyPackageTree } from '../../edition/runtime/cli/lib/verify-package.mjs'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const buildScript = join(repoRoot, 'tools/build/build-runtime.mjs')
const plan = loadComponentPlan(join(repoRoot, 'edition/runtime/components.json'))
const EPOCH = 1_700_000_000
const BUILT_AT = new Date(EPOCH * 1000).toISOString()
const tarSupportsZstd = spawnSync('tar', ['--help'], { encoding: 'utf8' }).stdout.includes('--zstd')

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

function temporary(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix))
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

function write(root, path, content, mode) {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
  if (mode !== undefined) chmodSync(join(root, path), mode)
}

/** 一棵最小的版本目录：核心文件 + 组件声明里的每一条路径 + 扫描 SBOM 要用的几个包。 */
function stagedTree(root, version = '9.9.9') {
  write(root, 'bin/tokenworks', '#!/bin/sh\n', 0o755)
  write(root, 'bin/tokenworks.mjs', '// cli\n')
  write(root, 'install.sh', '#!/bin/sh\n', 0o755)
  write(root, 'lib/tokenworks/cli.mjs', '// lib\n')
  write(root, 'share/runtime.patch.yml', 'patches: []\n')
  write(root, 'share/build.json', `${JSON.stringify({ schemaVersion: 1, version, target: 'linux-x64', builtAt: BUILT_AT }, null, 2)}\n`)
  write(root, 'runtime/node/bin/node', '#!/bin/sh\n', 0o755)
  write(root, 'runtime/node/LICENSE', 'Permission is hereby granted, free of charge, to any person obtaining a copy\n')
  write(root, 'runtime/dsh/package.json', `${JSON.stringify({ name: 'dsh-tree', version: '0.3.0-rc.3' }, null, 2)}\n`)
  write(root, 'runtime/dsh/desktop-runtime.json', `${JSON.stringify({ schemaVersion: 1, release: { version: '0.3.0-rc.3' }, sharedPackages: [], files: [] }, null, 2)}\n`)
  write(root, 'runtime/dsh/node_modules/@deepseek-ai/dsh/package.json', `${JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.3.0-rc.3' }, null, 2)}\n`)
  write(root, 'runtime/dsh/node_modules/@deepseek-ai/dsh/LICENSE', 'Permission is hereby granted, free of charge\n')
  write(root, 'runtime/dsh/node_modules/@ustc/tokenworks-desktop/package.json', `${JSON.stringify({ name: '@ustc/tokenworks-desktop', version: '0.3.3' }, null, 2)}\n`)
  write(root, 'runtime/dsh/node_modules/example/package.json', `${JSON.stringify({ name: 'example', version: '1.0.0', license: 'MIT', repository: { type: 'git', url: 'git+https://example.invalid/example.git' } }, null, 2)}\n`)
  write(root, 'runtime/dsh/node_modules/example/LICENSE', 'Permission is hereby granted, free of charge\n')
  write(root, 'runtime/dsh/node_modules/example/NOTICE.md', 'notice\n')
  write(root, 'runtime/primary-runtime/runtime.json', `${JSON.stringify({
    desktopVersion: '0.3.0-rc.3', payloadDigest: 'a'.repeat(64), python: '3.12.16', node: '24.24.0', pnpm: '11.29.1',
    pythonPackages: { numpy: '2.3.5' },
  }, null, 2)}\n`)
  for (const component of plan.components) {
    for (const path of component.paths) write(root, `${path}/payload.bin`, `${component.id}:${path}\n`, 0o600)
  }
}

function tarEntries(archive) {
  const run = spawnSync('tar', ['--zstd', '-tf', archive], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  // tar 列目录条目时名字带结尾的 /，这里统一去掉。
  return run.stdout.split('\n').filter(Boolean).map(name => (name === '.' ? '.' : name.replace(/^\.\//, '').replace(/\/$/, '')))
}

test('tar 参数是确定性的：gnu 格式、按名字排序、固定 mtime、属主与组归零、数字属主', () => {
  const args = tarArguments({ file: '/tmp/out.tar.zst', directory: '/tmp/tree', list: '/tmp/list.txt', sourceDateEpoch: EPOCH })
  for (const expected of ['--format=gnu', '--sort=name', `--mtime=@${EPOCH}`, '--owner=0', '--group=0', '--numeric-owner', '--zstd', '--no-recursion', '--verbatim-files-from', '--files-from=/tmp/list.txt']) {
    assert.ok(args.includes(expected), expected)
  }
  assert.ok(args.indexOf('-C') < args.indexOf('--files-from=/tmp/list.txt'), '-C 必须排在 --files-from 前面')
  assert.equal(args[args.indexOf('-C') + 1], '/tmp/tree')
  // 两次调用参数完全相同（不读时钟、不读环境）。
  assert.deepEqual(args, tarArguments({ file: '/tmp/out.tar.zst', directory: '/tmp/tree', list: '/tmp/list.txt', sourceDateEpoch: EPOCH }))
})

test('SOURCE_DATE_EPOCH 缺失或不是非负整数就让构建失败', () => {
  assert.equal(sourceDateEpoch({ SOURCE_DATE_EPOCH: '1797402283' }), 1_797_402_283)
  assert.equal(sourceDateEpoch({ SOURCE_DATE_EPOCH: '0' }), 0)
  for (const value of [undefined, '', '-1', '1.5', 'abc', ' 12']) {
    assert.throws(() => sourceDateEpoch({ SOURCE_DATE_EPOCH: value }), /SOURCE_DATE_EPOCH/)
  }
})

test('权限归一：目录 0755，有执行位的文件 0755，其余 0644', () => {
  assert.equal(normaliseMode(0o700), 0o755)
  assert.equal(normaliseMode(0o644), 0o644)
  assert.equal(normaliseMode(0o600), 0o644)
  assert.equal(normaliseMode(0o664), 0o644)
  assert.equal(normaliseMode(0o750), 0o755)

  const t = temporary('tokenworks-modes-')
  try {
    write(t.root, 'bin/run', '#!/bin/sh\n', 0o700)
    write(t.root, 'lib/plain.mjs', '// x\n', 0o600)
    write(t.root, 'lib/also-exec', 'x\n', 0o711)
    mkdirSync(join(t.root, 'empty'), { recursive: true })
    chmodSync(join(t.root, 'empty'), 0o700)
    normaliseTreeModes(t.root)
    assert.equal(statSync(join(t.root, 'bin/run')).mode & 0o777, 0o755)
    assert.equal(statSync(join(t.root, 'lib/plain.mjs')).mode & 0o777, 0o644)
    assert.equal(statSync(join(t.root, 'lib/also-exec')).mode & 0o777, 0o755)
    assert.equal(statSync(join(t.root, 'empty')).mode & 0o777, 0o755)
    assert.equal(statSync(join(t.root, 'lib')).mode & 0o777, 0o755)
  } finally { t.cleanup() }
})

test('组件划分：核心与组件各拿各的文件，互不重叠', () => {
  const entries = [
    'bin/tokenworks', 'share/build.json', 'runtime/node/bin/node',
    ...plan.components.flatMap(component => component.paths.flatMap(path => [path, `${path}/payload.bin`, `${path}/sub/deep.bin`])),
  ]
  const split = partitionEntries(plan, entries)
  assert.deepEqual(split.core, ['bin/tokenworks', 'runtime/node/bin/node', 'share/build.json'])
  for (const component of plan.components) {
    assert.deepEqual(split.components[component.id], component.paths.flatMap(path => [path, `${path}/payload.bin`, `${path}/sub/deep.bin`]).sort())
  }
  const everything = [...split.core, ...Object.values(split.components).flat()]
  assert.equal(new Set(everything).size, entries.length, '每个条目只归一边')
})

test('组件声明：非法路径、核心保留路径与互相重叠都拒绝', () => {
  for (const path of ['../escape', '/etc/passwd', 'media-browser/*', 'a//b', './a', 'a/./b', 'bin\\x', '']) {
    assert.equal(isRelativePath(path), false, path)
  }
  assert.equal(isRelativePath('runtime/dsh/node_modules/@deepseek-ai/libreoffice-kit'), true)
  assert.equal(pathsOverlap('a', 'a/b'), true)
  assert.equal(pathsOverlap('a', 'b'), false)

  const base = { schemaVersion: 1, components: [{ id: 'browser', title: '浏览器', description: '…', default: false, paths: ['media-browser'] }] }
  assert.deepEqual(parseComponentPlan(base).components[0].paths, ['media-browser'])
  const invalid = [
    [{ ...base, schemaVersion: 2 }, /格式/],
    [{ ...base, components: [{ ...base.components[0], id: 'Browser' }] }, /id 不合法/],
    [{ ...base, components: [base.components[0], base.components[0]] }, /重复/],
    [{ ...base, components: [{ ...base.components[0], default: 'yes' }] }, /default/],
    [{ ...base, components: [{ ...base.components[0], paths: [] }] }, /没有路径/],
    [{ ...base, components: [{ ...base.components[0], paths: ['media-browser/*'] }] }, /不合法/],
    // 核心必须保留的路径：既不能是它本身，也不能落在它里面或包含它。
    ...CORE_RESERVED.map(reserved => [{ ...base, components: [{ ...base.components[0], paths: [reserved] }] }, /核心必须保留/]),
    [{ ...base, components: [{ ...base.components[0], paths: ['share/extra'] }] }, /核心必须保留/],
    [{ ...base, components: [{ ...base.components[0], paths: ['runtime'] }] }, /核心必须保留/],
    [{ schemaVersion: 1, components: [base.components[0], { id: 'media', title: '媒体', description: '…', default: false, paths: ['media-browser/sub'] }] }, /重叠/],
  ]
  for (const [document, pattern] of invalid) assert.throws(() => parseComponentPlan(document), pattern)
})

test('组件清单与摘要文件的格式', () => {
  const files = { browser: [{ path: 'media-browser/chrome-linux64/chrome', bytes: 1, sha256: 'b'.repeat(64) }] }
  const archives = { browser: { bytes: 2, sha256: 'c'.repeat(64), sha512: 'd'.repeat(88) } }
  const document = buildComponentsDocument({
    version: '9.9.9', target: 'linux-x64',
    plan: { components: [{ id: 'browser', title: '浏览器', description: '…', default: false }] },
    files, archives,
  })
  assert.deepEqual(Object.keys(document), ['schemaVersion', 'version', 'target', 'components'])
  assert.deepEqual(Object.keys(document.components[0]), ['id', 'title', 'description', 'default', 'archive', 'bytes', 'sha256', 'sha512', 'files'])
  assert.equal(document.components[0].archive, 'tokenworks-runtime-9.9.9-linux-x64.browser.tar.zst')
  assert.equal(componentArchiveName('1.2.3', 'linux-x64', 'office'), 'tokenworks-runtime-1.2.3-linux-x64.office.tar.zst')
})

test('SBOM、构建出处与第三方声明：字段齐全，同样的输入逐字节相同，不带绝对路径、主机名与当前时间', () => {
  const t = temporary('tokenworks-sbom-')
  try {
    stagedTree(t.root)
    const inputs = collectSupplyChainInputs({
      stagedRoot: t.root, repoRoot, version: '9.9.9', target: 'linux-x64', sourceDateEpoch: EPOCH, builtAt: BUILT_AT,
      env: { TOKENWORKS_COMMIT: 'e'.repeat(40) },
    })
    const spdx = buildSpdx(inputs)
    const cyclonedx = buildCycloneDx(inputs)
    const provenance = buildProvenance(inputs)
    const notices = buildThirdPartyNotices(inputs)

    assert.equal(spdx.spdxVersion, 'SPDX-2.3')
    assert.equal(spdx.dataLicense, 'CC0-1.0')
    assert.equal(spdx.SPDXID, 'SPDXRef-DOCUMENT')
    assert.equal(spdx.name, 'tokenworks-runtime-9.9.9-linux-x64')
    assert.equal(spdx.creationInfo.created, BUILT_AT)
    assert.ok(spdx.creationInfo.creators.length > 0)
    assert.match(spdx.documentNamespace, /^https:\/\/spdx\.org\/spdxdocs\/tokenworks-runtime-9\.9\.9-linux-x64-[a-f0-9]{32}$/)
    const npm = spdx.packages.find(entry => entry.name === 'example')
    assert.deepEqual(npm.externalRefs, [{ referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: 'pkg:npm/example@1.0.0' }])
    assert.equal(npm.licenseConcluded, 'MIT')
    assert.ok(spdx.relationships.some(row => row.relationshipType === 'DESCRIBES'))
    assert.ok(spdx.packages.some(entry => entry.name === 'node' && entry.checksums?.[0].checksumValue.length === 64))
    assert.equal(new Set(spdx.packages.map(entry => entry.SPDXID)).size, spdx.packages.length, 'SPDXID 不重复')

    assert.equal(cyclonedx.bomFormat, 'CycloneDX')
    assert.equal(cyclonedx.specVersion, '1.5')
    assert.match(cyclonedx.serialNumber, /^urn:uuid:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
    assert.equal(cyclonedx.metadata.timestamp, BUILT_AT)
    assert.equal(cyclonedx.metadata.component.name, 'tokenworks-runtime')
    const cdxNpm = cyclonedx.components.find(entry => entry.name === 'example')
    assert.equal(cdxNpm.purl, 'pkg:npm/example@1.0.0')
    assert.deepEqual(cdxNpm.licenses, [{ license: { id: 'MIT' } }])

    assert.deepEqual(Object.keys(provenance), ['schemaVersion', 'version', 'target', 'sourceDateEpoch', 'builtAt', 'tokenworks', 'dsh', 'node', 'pnpm', 'browser', 'primaryRuntime', 'tools', 'runner'])
    assert.equal(provenance.tokenworks.commit, 'e'.repeat(40))
    assert.equal(provenance.sourceDateEpoch, EPOCH)
    assert.equal(provenance.builtAt, BUILT_AT)
    assert.equal(provenance.runner.image, null)
    assert.equal(provenance.primaryRuntime.pythonPackages.numpy, '2.3.5')

    assert.match(notices, /# 第三方组件声明/)
    assert.match(notices, /### MIT/)
    assert.match(notices, /`example@1\.0\.0` — 许可文件 `runtime\/dsh\/node_modules\/example\/LICENSE`/)
    assert.match(notices, /`runtime\/dsh\/node_modules\/example\/NOTICE\.md`/)

    // 同样的输入再算一遍：四个文件逐字节相同。
    const again = collectSupplyChainInputs({
      stagedRoot: t.root, repoRoot, version: '9.9.9', target: 'linux-x64', sourceDateEpoch: EPOCH, builtAt: BUILT_AT,
      env: { TOKENWORKS_COMMIT: 'e'.repeat(40) },
    })
    assert.equal(JSON.stringify(buildSpdx(again)), JSON.stringify(spdx))
    assert.equal(JSON.stringify(buildCycloneDx(again)), JSON.stringify(cyclonedx))
    assert.equal(JSON.stringify(buildProvenance(again)), JSON.stringify(provenance))
    assert.equal(buildThirdPartyNotices(again), notices)

    // 不带构建机的东西：临时目录、主机名、当前时间。
    const text = [JSON.stringify(spdx), JSON.stringify(cyclonedx), JSON.stringify(provenance), notices].join('\n')
    assert.equal(text.includes(t.root), false)
    assert.equal(text.includes(tmpdir()), false)
    // 主机名太短时可能撞上正常内容里的子串，只在它像个主机名时才查。
    if (hostname().length >= 6) assert.equal(text.includes(hostname()), false)
    assert.equal(text.includes(new Date().toISOString().slice(0, 10)), false)
    assert.equal(licenseId({ type: 'Apache-2.0' }), 'Apache-2.0')
    assert.equal(licenseId([{ type: 'MIT' }, 'Apache-2.0']), 'MIT AND Apache-2.0')
  } finally { t.cleanup() }
})

test('打包：核心包不含组件路径，组件包只含自己的路径，两次打包逐字节相同', { skip: tarSupportsZstd ? false : 'tar 不支持 --zstd' }, async () => {
  const staged = temporary('tokenworks-package-tree-')
  const first = temporary('tokenworks-package-a-')
  const second = temporary('tokenworks-package-b-')
  try {
    stagedTree(staged.root)
    const archiveOf = directory => join(directory, 'tokenworks-runtime-9.9.9-linux-x64.tar.zst')
    const run = (directory, extra) => spawnSync(process.execPath, [buildScript, 'package', staged.root, '--out', archiveOf(directory), ...extra],
      { encoding: 'utf8', env: { ...process.env, SOURCE_DATE_EPOCH: String(EPOCH) } })
    const a = run(first.root, ['--check-deterministic'])
    assert.equal(a.status, 0, `${a.stdout}\n${a.stderr}`)
    assert.match(a.stdout, /两次打包逐字节相同/)
    const b = run(second.root, [])
    assert.equal(b.status, 0, `${b.stdout}\n${b.stderr}`)

    // 核心包：没有组件路径，带清单与组件清单。
    const core = tarEntries(archiveOf(first.root))
    assert.ok(core.includes('share/components.json') && core.includes('share/manifest.json') && core.includes('bin/tokenworks'))
    for (const component of plan.components) {
      for (const path of component.paths) assert.equal(core.some(entry => entry === path || entry.startsWith(`${path}/`)), false, `核心包里有 ${path}`)
    }

    // 组件包：恰好只有自己的路径；components-digests.json 记的是归档自己的摘要。
    const digests = JSON.parse(readFileSync(join(first.root, 'components-digests.json'), 'utf8'))
    assert.deepEqual(digests.map(entry => entry.id), plan.components.map(component => component.id))
    for (const component of plan.components) {
      const file = join(first.root, componentArchiveName('9.9.9', 'linux-x64', component.id))
      const entries = tarEntries(file)
      const expected = component.paths.flatMap(path => [path, `${path}/payload.bin`]).sort()
      assert.deepEqual(entries.filter(entry => entry !== '.').sort(), expected)
      const digest = digests.find(entry => entry.id === component.id)
      assert.equal(digest.fileName, componentArchiveName('9.9.9', 'linux-x64', component.id))
      assert.equal(digest.sha256, sha256(readFileSync(file)))
      assert.equal(digest.bytes, statSync(file).size)
      assert.match(digest.sha512, /^[A-Za-z0-9+/]{86,}=*$/)
    }

    // 树里的组件清单与核心清单：组件文件只在组件清单里，核心清单登记了 components.json。
    const document = JSON.parse(readFileSync(join(staged.root, 'share/components.json'), 'utf8'))
    assert.equal(document.schemaVersion, 1)
    assert.equal(document.version, '9.9.9')
    assert.equal(document.target, 'linux-x64')
    for (const component of document.components) {
      // 组件清单里的文件表按路径排序。
      assert.deepEqual(component.files.map(entry => entry.path), plan.components.find(row => row.id === component.id).paths.map(path => `${path}/payload.bin`).sort())
      assert.equal(typeof component.default, 'boolean')
      assert.match(component.archive, /^tokenworks-runtime-9\.9\.9-linux-x64\.[a-z0-9-]+\.tar\.zst$/)
    }
    const manifest = JSON.parse(readFileSync(join(staged.root, 'share/manifest.json'), 'utf8'))
    assert.ok(manifest.files.some(entry => entry.path === 'share/components.json'))
    for (const component of plan.components) {
      for (const path of component.paths) assert.equal(manifest.files.some(entry => entry.path.startsWith(`${path}/`)), false, `核心清单里有 ${path}`)
    }

    // 两次独立打包（不同进程、不同输出目录）逐字节相同。
    assert.equal(sha256(readFileSync(archiveOf(first.root))), sha256(readFileSync(archiveOf(second.root))))
    for (const component of plan.components) {
      const name = componentArchiveName('9.9.9', 'linux-x64', component.id)
      assert.equal(sha256(readFileSync(join(first.root, name))), sha256(readFileSync(join(second.root, name))))
    }

    // 包内清单核对通过（含组件文件）。
    const verified = await verifyPackageTree(staged.root)
    assert.equal(verified.components[plan.components[0].id].installed, true)
  } finally { staged.cleanup(); first.cleanup(); second.cleanup() }
})

test('打包的时间戳：SOURCE_DATE_EPOCH 优先，其次是 build.json 的 builtAt；非法值让构建失败', { skip: tarSupportsZstd ? false : 'tar 不支持 --zstd' }, () => {
  const staged = temporary('tokenworks-package-epoch-')
  const out = temporary('tokenworks-package-epoch-out-')
  try {
    stagedTree(staged.root)
    // 树里没有组件（不建组件路径），build.json 的 builtAt 是 2020-01-02T03:04:05Z。
    for (const component of plan.components) for (const path of component.paths) rmSync(join(staged.root, path), { recursive: true, force: true })
    write(staged.root, 'share/build.json', `${JSON.stringify({ schemaVersion: 1, version: '9.9.9', target: 'linux-x64', builtAt: '2020-01-02T03:04:05.000Z' }, null, 2)}\n`)
    const archive = join(out.root, 'tokenworks-runtime-9.9.9-linux-x64.tar.zst')
    const env = { ...process.env, TZ: 'UTC' }
    delete env.SOURCE_DATE_EPOCH
    // 改了 build.json 之后清单要重算：package 会按清单逐文件核对，对不上就不出包。
    const refreshed = spawnSync(process.execPath, [buildScript, 'manifest', staged.root], { encoding: 'utf8', env })
    assert.equal(refreshed.status, 0, `${refreshed.stdout}\n${refreshed.stderr}`)
    const run = spawnSync(process.execPath, [buildScript, 'package', staged.root, '--out', archive], { encoding: 'utf8', env })
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`)
    const listing = spawnSync('tar', ['--zstd', '-tvf', archive], { encoding: 'utf8', env })
    assert.equal(listing.status, 0, listing.stderr)
    assert.match(listing.stdout.split('\n')[0], /2020-01-02 03:04/)
    assert.deepEqual(readdirSync(out.root).sort(), ['tokenworks-runtime-9.9.9-linux-x64.tar.zst', 'tokenworks-runtime-9.9.9-linux-x64.tar.zst.sha256'],
      '没有组件的树不打组件包，也不写 components-digests.json')

    const broken = spawnSync(process.execPath, [buildScript, 'package', staged.root, '--out', archive], { encoding: 'utf8', env: { ...env, SOURCE_DATE_EPOCH: 'yesterday' } })
    assert.equal(broken.status, 1)
    assert.match(broken.stderr, /SOURCE_DATE_EPOCH/)
  } finally { staged.cleanup(); out.cleanup() }
})

test('组件路径：一条都不在的组件不打包，只缺一部分就让构建失败', () => {
  const t = temporary('tokenworks-presence-')
  try {
    stagedTree(t.root)
    const full = { components: plan.components }
    assert.deepEqual(componentPresence(full, t.root).map(component => component.id), plan.components.map(component => component.id))
    // 只留一条路径：缺一部分。
    const partial = { components: [{ ...plan.components[0], paths: [plan.components[0].paths[0], 'media-browser/missing'] }] }
    assert.throws(() => componentPresence(partial, t.root), /缺一部分/)
    // 一条都不在：这棵树不带这个组件。
    const absent = { components: [{ ...plan.components[0], paths: ['nowhere/at/all'] }] }
    assert.deepEqual(componentPresence(absent, t.root), [])
  } finally { t.cleanup() }
})
