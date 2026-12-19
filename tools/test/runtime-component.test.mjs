// 按需组件（§12.3）：签名组件清单的校验、带组件的安装目录核对、component 命令的安装与移除、升级后补装、签名工具。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { component, restoreComponents } from '../../edition/runtime/cli/lib/commands/component.mjs'
import { errorDocument, exitCodeOf } from '../../edition/runtime/cli/lib/errors.mjs'
import { setOutput } from '../../edition/runtime/cli/lib/output.mjs'
import { setInputPolicy } from '../../edition/runtime/cli/lib/prompt.mjs'
import { softwareUpdateSource, verifiedComponentRelease } from '../../edition/runtime/cli/lib/software-update-protocol.mjs'
import { verifyPackageTree } from '../../edition/runtime/cli/lib/verify-package.mjs'
import { installation } from './fixtures/runtime-installation.mjs'

const repo = fileURLToPath(new URL('../..', import.meta.url))
const BASE = 'https://updates.example.test/tokenworks/releases/download'
const VERSION = '0.3.3'
const sha256 = value => createHash('sha256').update(value).digest('hex')
const sha512 = value => createHash('sha512').update(value).digest('base64')
const iso = date => date.toISOString().replace(/\.\d+Z$/, 'Z')

function keys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
  const source = softwareUpdateSource({
    manifestURL: `${BASE}/stable/latest-runtime-linux-x64.json`, publicKey: raw, distribution: 'tokenworks-runtime', target: 'runtime-linux-x64',
  })
  return { raw, privateKey, source }
}

/** 用测试私钥签一份组件清单（改内容、改时间的用例直接用它）。 */
function seal(key, components, { version = VERSION, expiresAt = iso(new Date(Date.now() + 86_400_000)) } = {}) {
  const document = {
    schemaVersion: 1, distribution: 'tokenworks-runtime', channel: 'stable', version, target: 'runtime-linux-x64',
    publishedAt: '2026-01-01T00:00:00Z', expiresAt, components,
  }
  const body = Buffer.from(`${JSON.stringify(document, null, 2)}\n`)
  return { body, signature: Buffer.from(`${sign(null, body, key.privateKey).toString('base64')}\n`) }
}

const entry = (id = 'browser', version = VERSION) => {
  const fileName = `tokenworks-runtime-${version}-linux-x64.${id}.tar.zst`
  return { id, fileName, bytes: 10, sha256: 'a'.repeat(64), sha512: Buffer.alloc(64, 7).toString('base64'), url: `${BASE}/stable/${fileName}` }
}
const verify = (key, sealed, currentVersion = VERSION) => verifiedComponentRelease(sealed.body, sealed.signature, { source: key.source, selectedChannel: 'stable', currentVersion })
const throwsCode = (code, run) => assert.throws(run, error => error?.code === code, `应为 ${code}`)
const rejectsCode = (code, run) => assert.rejects(run, error => error?.code === code, `应为 ${code}`)

/** 版本目录里的组件登记：核心清单不含组件文件，组件文件记在 share/components.json 里。 */
function componentsDocument(files, { id = 'browser', archive = `tokenworks-runtime-${VERSION}-linux-x64.browser.tar.zst`, bytes = 1, digest = 'b'.repeat(64) } = {}) {
  return {
    schemaVersion: 1, version: VERSION, target: 'linux-x64',
    components: [{
      id, title: '浏览器', description: '', default: true, archive, bytes, sha256: digest, sha512: Buffer.alloc(64, 9).toString('base64'),
      files: Object.entries(files).map(([path, content]) => ({ path, bytes: Buffer.byteLength(content), sha256: sha256(content) })),
    }],
  }
}

function writeTree(root, core, componentFiles) {
  for (const [path, content] of Object.entries({ ...core, ...componentFiles })) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  if (componentFiles !== undefined) writeFileSync(join(root, 'share', 'components.json'), `${JSON.stringify(componentsDocument(componentFiles))}\n`)
  // 核心清单：核心文件，加上组件清单自己（它随核心包走）。
  const listed = { ...core, ...(componentFiles === undefined ? {} : { 'share/components.json': readFileSync(join(root, 'share', 'components.json'), 'utf8') }) }
  const manifest = { schemaVersion: 1, version: VERSION, target: 'linux-x64', files: Object.entries(listed).map(([path, content]) => ({ path, bytes: Buffer.byteLength(content), sha256: sha256(content) })) }
  writeFileSync(join(root, 'share', 'manifest.json'), `${JSON.stringify(manifest)}\n`)
}

test('a signed component document is accepted only for the installed version, the right key and the channel prefix', () => {
  const key = keys()
  const good = seal(key, [entry()])
  assert.deepEqual(verify(key, good).components, [entry()])
  // 换一把钥匙签：签名无效。
  throwsCode('invalid-signature', () => verify(key, seal(keys(), [entry()])))
  // 清单是别的版本的。
  throwsCode('invalid-version', () => verify(key, seal(key, [entry('browser', '0.3.9')], { version: '0.3.9' }), '0.3.3'))
  // 过期。
  throwsCode('expired', () => verify(key, seal(key, [entry()], { expiresAt: '2020-01-01T00:00:00Z' })))
  // 下载地址不在渠道前缀之下、文件名与版本和 id 对不上、id 重复。
  throwsCode('untrusted-artifact', () => verify(key, seal(key, [{ ...entry(), url: 'https://elsewhere.example/browser.tar.zst' }])))
  throwsCode('invalid-artifact', () => verify(key, seal(key, [{ ...entry(), fileName: 'tokenworks-runtime-0.3.3-linux-x64.office.tar.zst' }])))
  throwsCode('invalid-artifact', () => verify(key, seal(key, [entry(), entry()])))
  // 摘要位数不对。
  throwsCode('invalid-artifact', () => verify(key, seal(key, [{ ...entry(), sha256: 'abc' }])))
})

test('the package verifier checks installed components against their own list and allows missing ones', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tokenworks-components-'))
  try {
    const core = { 'bin/tokenworks': 'launcher\n', 'share/build.json': '{"version":"0.3.3"}\n' }
    const browser = { 'media-browser/chrome-linux64/chrome': 'chrome\n' }
    writeTree(root, core, browser)
    const installed = await verifyPackageTree(root)
    assert.equal(installed.files, 3)
    assert.deepEqual(installed.components, { browser: { installed: true, files: 1, expected: 1 } })

    // 组件没装：核心文件齐全就算通过。
    rmSync(join(root, 'media-browser'), { recursive: true, force: true })
    assert.deepEqual((await verifyPackageTree(root)).components, { browser: { installed: false, files: 0, expected: 1 } })

    // 组件文件被改过、多了清单外的东西、核心文件缺失：都算不一致。
    mkdirSync(join(root, 'media-browser/chrome-linux64'), { recursive: true })
    writeFileSync(join(root, 'media-browser/chrome-linux64/chrome'), 'tampered\n')
    await rejectsCode('package-invalid', () => verifyPackageTree(root))
    rmSync(join(root, 'media-browser'), { recursive: true, force: true })
    writeFileSync(join(root, 'bin/extra'), 'x\n')
    await rejectsCode('package-invalid', () => verifyPackageTree(root))
    rmSync(join(root, 'bin/extra'))
    rmSync(join(root, 'bin/tokenworks'))
    await rejectsCode('package-invalid', () => verifyPackageTree(root))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

/** 一个装了组件清单的假安装，外加一份签好名的组件清单和按地址给出的下载内容。 */
async function staged() {
  const key = keys()
  const fixture = installation()
  const saved = { ...process.env }
  Object.assign(process.env, fixture.env)
  const componentFiles = { 'media-browser/chrome-linux64/chrome': 'chrome-binary\n', 'media-browser/notes.txt': 'notes\n' }
  const source = mkdtempSync(join(tmpdir(), 'tokenworks-component-src-'))
  for (const [path, content] of Object.entries(componentFiles)) {
    mkdirSync(join(source, path, '..'), { recursive: true })
    writeFileSync(join(source, path), content)
  }
  // 归档写在源目录之外：写进正在打包的目录里，tar 会报「file changed as we read it」。
  const archiveDirectory = mkdtempSync(join(tmpdir(), 'tokenworks-component-archive-'))
  const archive = join(archiveDirectory, 'browser.tar.zst')
  const packed = spawnSync('tar', ['--zstd', '-cf', archive, '-C', source, '.'], { encoding: 'utf8' })
  assert.equal(packed.status, 0, packed.stderr)
  const payload = readFileSync(archive)
  const fileName = `tokenworks-runtime-${VERSION}-linux-x64.browser.tar.zst`
  const document = componentsDocument(componentFiles, { archive: fileName, bytes: payload.length, digest: sha256(payload) })
  document.components[0].sha512 = sha512(payload)
  writeFileSync(join(fixture.version, 'share', 'components.json'), `${JSON.stringify(document)}\n`)
  writeFileSync(join(fixture.version, 'share', 'runtime-updates.json'), `${JSON.stringify({
    schemaVersion: 1, baseURL: BASE, distribution: 'tokenworks-runtime', channel: 'stable', publicKey: key.raw,
  })}\n`)
  const sealed = seal(key, [{
    id: 'browser', fileName, bytes: payload.length, sha256: sha256(payload), sha512: sha512(payload), url: `${BASE}/stable/${fileName}`,
  }])
  const respond = (body, status = 200) => ({
    ok: status >= 200 && status < 300, status,
    headers: { get: name => (name === 'content-length' ? String(body.length) : null) },
    arrayBuffer: async () => body,
    body: (async function* () { yield body })(),
  })
  const fetchImpl = async url => {
    const { pathname } = new URL(url)
    if (pathname.endsWith('.components.json')) return respond(sealed.body)
    if (pathname.endsWith('.components.json.sig')) return respond(sealed.signature)
    if (pathname.endsWith(fileName)) return respond(payload)
    return respond(Buffer.alloc(0), 404)
  }
  // 命令失败时按入口（cli.mjs）的方式呈现：JSON 模式给一份错误文档，否则一行说明；退出码按错误码映射。
  const capture = async (args, injected = { fetchImpl }) => {
    const lines = { out: [], err: [] }
    const stream = key => ({ write: chunk => { lines[key].push(String(chunk)); return true } })
    setOutput({ out: stream('out'), err: stream('err') })
    try {
      return { code: await component(args, injected), text: lines.out.join(''), err: lines.err.join('') }
    } catch (error) {
      // 失败时按入口（cli.mjs）的方式呈现：JSON 模式给一份错误文档（stdout），否则一行说明（stderr）；退出码按错误码映射。
      const json = args.includes('--json')
      const rendered = json ? `${JSON.stringify(errorDocument(error), null, 2)}\n` : `tokenworks: ${error?.message ?? error}\n`
      return { code: exitCodeOf(error), text: json ? `${lines.out.join('')}${rendered}` : lines.out.join(''), err: `${lines.err.join('')}${rendered}` }
    } finally { setOutput() }
  }
  return {
    fixture, key, componentFiles, document, payload, fileName, fetchImpl, capture,
    cleanup() {
      for (const name of Object.keys(fixture.env)) delete process.env[name]
      Object.assign(process.env, saved)
      fixture.cleanup()
      rmSync(source, { recursive: true, force: true })
      rmSync(archiveDirectory, { recursive: true, force: true })
    },
  }
}

test('component list, install, verify and remove work against a signed component document', async () => {
  const h = await staged()
  try {
    setInputPolicy({ noInput: true })
    const listed = JSON.parse((await h.capture(['list', '--json'])).text)
    assert.deepEqual(listed.components.map(item => [item.id, item.installed, item.default, item.expected]), [['browser', false, true, 2]])

    // 非交互又没给 --yes：要确认，不下载。
    const refused = await h.capture(['install', 'browser', '--json'])
    assert.equal(refused.code, 14)
    assert.equal(statSync(join(h.fixture.version, 'media-browser'), { throwIfNoEntry: false }), undefined)

    const installed = JSON.parse((await h.capture(['install', 'browser', '--yes', '--json'])).text)
    assert.deepEqual(installed.component, { id: 'browser', bytes: h.payload.length, files: 2 })
    assert.equal(readFileSync(join(h.fixture.version, 'media-browser/chrome-linux64/chrome'), 'utf8'), 'chrome-binary\n')
    assert.equal(JSON.parse((await h.capture(['list', '--json'])).text).components[0].installed, true)
    assert.equal((await h.capture(['install', 'browser', '--yes', '--json'])).code, 0)

    // 签名清单里的摘要和核心包里的组件登记对不上：拒绝，什么都不装。
    const other = await staged()
    try {
      other.document.components[0].sha256 = 'c'.repeat(64)
      writeFileSync(join(other.fixture.version, 'share', 'components.json'), `${JSON.stringify(other.document)}\n`)
      const mismatch = await other.capture(['install', 'browser', '--yes', '--json'])
      assert.equal(mismatch.code, 12)
      assert.equal(JSON.parse(mismatch.text).error.code, 'invalid-manifest')
      assert.equal(statSync(join(other.fixture.version, 'media-browser'), { throwIfNoEntry: false }), undefined)
    } finally { other.cleanup() }

    const removed = JSON.parse((await h.capture(['remove', 'browser', '--yes', '--json'])).text)
    assert.equal(removed.removed, 2)
    for (const path of Object.keys(h.componentFiles)) assert.equal(statSync(join(h.fixture.version, path), { throwIfNoEntry: false }), undefined)
    assert.equal(JSON.parse((await h.capture(['list', '--json'])).text).components[0].installed, false)
    assert.equal((await h.capture(['install', 'office', '--yes'])).code, 2)
  } finally { h.cleanup() }
})

test('component verify checks the whole install directory, components included', async () => {
  const h = await staged()
  try {
    setInputPolicy({ noInput: true })
    // 真包里没有符号链接；这个假安装用符号链接顶替自带的 Node，核对前先去掉。
    rmSync(join(h.fixture.version, 'runtime', 'node', 'bin', 'node'), { force: true })
    // 给这个假安装补一份核心清单（不含组件文件）。
    const files = []
    const walk = directory => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const full = join(directory, entry.name)
        if (entry.isDirectory()) { walk(full); continue }
        const path = relative(h.fixture.version, full).split(sep).join('/')
        if (path === 'share/manifest.json') continue
        files.push({ path, bytes: statSync(full).size, sha256: sha256(readFileSync(full)) })
      }
    }
    walk(h.fixture.version)
    writeFileSync(join(h.fixture.version, 'share', 'manifest.json'), `${JSON.stringify({ schemaVersion: 1, version: VERSION, target: 'linux-x64', files })}\n`)

    const before = JSON.parse((await h.capture(['verify', '--json'])).text)
    assert.equal(before.ok, true)
    assert.deepEqual(before.components, { browser: { installed: false, files: 0, expected: 2 } })
    assert.equal((await h.capture(['install', 'browser', '--yes'])).code, 0)
    const after = JSON.parse((await h.capture(['verify', '--json'])).text)
    assert.deepEqual(after.components, { browser: { installed: true, files: 2, expected: 2 } })

    writeFileSync(join(h.fixture.version, 'media-browser/notes.txt'), 'changed\n')
    const broken = await h.capture(['verify', '--json'])
    assert.equal(broken.code, 1)
    assert.equal(JSON.parse(broken.text).error.code, 'package-invalid')
  } finally { h.cleanup() }
})

test('an upgrade re-installs the components the previous version had, and says so when one cannot be fetched', async () => {
  const h = await staged()
  try {
    const oldRoot = mkdtempSync(join(tmpdir(), 'tokenworks-old-'))
    const target = mkdtempSync(join(tmpdir(), 'tokenworks-new-'))
    try {
      // 上一版：组件装好了；新版本：只有核心文件。两棵树的组件登记与发行方配置相同。
      const updates = readFileSync(join(h.fixture.version, 'share', 'runtime-updates.json'))
      for (const [root, core] of [[oldRoot, { 'bin/tokenworks': 'old\n' }], [target, { 'bin/tokenworks': 'new\n' }]]) {
        const files = root === oldRoot ? { ...core, ...h.componentFiles } : core
        for (const [path, content] of Object.entries(files)) {
          mkdirSync(join(root, path, '..'), { recursive: true })
          writeFileSync(join(root, path), content)
        }
        mkdirSync(join(root, 'share'), { recursive: true })
        writeFileSync(join(root, 'share', 'components.json'), `${JSON.stringify(h.document)}\n`)
        writeFileSync(join(root, 'share', 'runtime-updates.json'), updates)
      }

      const lines = []
      const restored = await restoreComponents({ oldRoot, target, version: VERSION, stateHome: h.fixture.layout.stateHome, fetchImpl: h.fetchImpl, say: line => lines.push(line) })
      assert.deepEqual(restored.map(item => item.id), ['browser'])
      assert.equal(readFileSync(join(target, 'media-browser/chrome-linux64/chrome'), 'utf8'), 'chrome-binary\n')

      // 取不到组件清单：说明原因，不抛。
      const unreachable = mkdtempSync(join(tmpdir(), 'tokenworks-new2-'))
      mkdirSync(join(unreachable, 'share'), { recursive: true })
      writeFileSync(join(unreachable, 'share', 'components.json'), `${JSON.stringify(h.document)}\n`)
      writeFileSync(join(unreachable, 'share', 'runtime-updates.json'), updates)
      const missing = []
      const none = await restoreComponents({
        oldRoot, target: unreachable, version: VERSION, stateHome: h.fixture.layout.stateHome,
        fetchImpl: async () => ({ ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => Buffer.alloc(0) }),
        say: line => missing.push(line),
      })
      assert.deepEqual(none, [])
      assert.match(missing.join('\n'), /组件 browser 没有装上/)
      rmSync(unreachable, { recursive: true, force: true })
    } finally {
      for (const directory of [oldRoot, target]) rmSync(directory, { recursive: true, force: true })
    }
  } finally { h.cleanup() }
})

test('the signing tool writes a component document the client accepts, and refuses a mismatched digest list', () => {
  const key = keys()
  const root = mkdtempSync(join(tmpdir(), 'tokenworks-sign-'))
  try {
    const keyFile = join(root, 'key.pem')
    writeFileSync(keyFile, key.privateKey.export({ format: 'pem', type: 'pkcs8' }))
    const config = join(root, 'publisher.json')
    writeFileSync(config, `${JSON.stringify({ schemaVersion: 1, baseURL: BASE, distribution: 'tokenworks-runtime', channel: 'stable', publicKey: key.raw })}\n`)
    const index = [{ id: 'browser', fileName: 'tokenworks-runtime-0.3.4-linux-x64.browser.tar.zst', bytes: 4321, sha256: 'd'.repeat(64), sha512: Buffer.alloc(64, 3).toString('base64') }]
    const indexFile = join(root, 'components-digests.json')
    writeFileSync(indexFile, `${JSON.stringify(index)}\n`)
    const run = extra => spawnSync(process.execPath, [join(repo, 'tools/release/runtime-update-manifest.mjs'),
      '--version', '0.3.4', '--key', keyFile, '--file-name', 'tokenworks-runtime-0.3.4-linux-x64.tar.zst',
      '--bytes', '1234', '--sha256', 'e'.repeat(64), '--sha512', Buffer.alloc(64, 5).toString('base64'), '--out', join(root, 'out'), ...extra],
    { encoding: 'utf8', env: { ...process.env, TOKENWORKS_RUNTIME_UPDATES_CONFIG: config } })

    const signed = run(['--components', indexFile])
    assert.equal(signed.status, 0, signed.stderr)
    const body = readFileSync(join(root, 'out', 'latest-runtime-linux-x64.components.json'))
    const signature = readFileSync(join(root, 'out', 'latest-runtime-linux-x64.components.json.sig'))
    const release = verifiedComponentRelease(body, signature, { source: key.source, selectedChannel: 'stable', currentVersion: '0.3.4' })
    assert.deepEqual(release.components, [{ ...index[0], url: `${BASE}/stable/${index[0].fileName}` }])

    writeFileSync(indexFile, `${JSON.stringify([{ ...index[0], fileName: 'browser.tar.zst' }])}\n`)
    const wrong = run(['--components', indexFile])
    assert.equal(wrong.status, 1)
    assert.match(wrong.stderr, /文件名应为/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
