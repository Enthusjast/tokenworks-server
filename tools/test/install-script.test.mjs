// 仓库根目录的 install.sh（一键安装）与包内安装脚本（edition/runtime/cli/install.sh）：
// 首装按签名清单核对，下载的包按清单里的字节数与摘要核对，解包后按包内清单逐文件核对。
//
// 用例起一个本机 HTTPS 服务冒充发行源（自签证书经 CURL_CA_BUNDLE 信任），包是按真实工具链打出来的小包。
// 安装脚本必须异步跑（execFile）：服务就在这个进程里，同步等待会把它的事件循环堵死。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto'
import { execFile, spawnSync } from 'node:child_process'
import { createServer } from 'node:https'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyPackageTree } from '../../edition/runtime/cli/lib/verify-package.mjs'

const repo = fileURLToPath(new URL('../..', import.meta.url))
const installScript = join(repo, 'install.sh')
const packagedInstaller = join(repo, 'edition/runtime/cli/install.sh')
const manifestTool = join(repo, 'tools/release/runtime-update-manifest.mjs')
const buildTool = join(repo, 'tools/build/build-runtime.mjs')
const REPO = 'example/tokenworks-server'
const VERSION = '0.3.4'
const FILE = `tokenworks-runtime-${VERSION}-linux-x64.tar.zst`

for (const [command, args] of [['openssl', ['version']], ['zstd', ['--version']], ['curl', ['--version']], ['tar', ['--help']]]) {
  const probe = spawnSync(command, args, { encoding: 'utf8' })
  if (probe.status !== 0) assert.fail(`安装脚本的测试需要 ${command}`)
}
assert.match(spawnSync('tar', ['--help'], { encoding: 'utf8' }).stdout, /--zstd/, '安装脚本的测试需要支持 --zstd 的 tar')

/** 跑一个子进程并收集输出；非零退出、超时都算失败，不抛。 */
function runProcess(command, args, options = {}) {
  return new Promise(resolve => {
    execFile(command, args, { encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
      resolve({ status: error === null ? 0 : (typeof error.code === 'number' ? error.code : 1), stdout: stdout ?? '', stderr: stderr ?? '', error })
    })
  })
}

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tokenworks-install-test-'))
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
  const keyFile = join(root, 'key.pem')
  writeFileSync(keyFile, privateKey.export({ format: 'pem', type: 'pkcs8' }))

  // 自签证书：CN/IP 127.0.0.1，测试里用 CURL_CA_BUNDLE 信任它。
  const cert = join(root, 'cert.pem')
  const certKey = join(root, 'cert-key.pem')
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', certKey, '-out', cert, '-days', '2',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { encoding: 'utf8' })
  assert.equal(made.status, 0, made.stderr)

  // 小包：真实的包内安装脚本、真实的清单核对模块，外加一个转给系统 Node 的自带 Node 占位。
  const makePackage = (name, { version = VERSION, extra = {} } = {}) => {
    const directory = join(root, name)
    mkdirSync(join(directory, 'bin'), { recursive: true })
    mkdirSync(join(directory, 'lib', 'tokenworks'), { recursive: true })
    mkdirSync(join(directory, 'share'), { recursive: true })
    mkdirSync(join(directory, 'runtime', 'node', 'bin'), { recursive: true })
    cpSync(packagedInstaller, join(directory, 'install.sh'))
    cpSync(join(repo, 'edition/runtime/cli/bin/tokenworks.mjs'), join(directory, 'bin', 'tokenworks.mjs'))
    writeFileSync(join(directory, 'bin', 'tokenworks'), '#!/bin/sh\nexec node "$(dirname -- "$0")/tokenworks.mjs" "$@"\n', { mode: 0o755 })
    cpSync(join(repo, 'edition/runtime/cli/lib/verify-package.mjs'), join(directory, 'lib', 'tokenworks', 'verify-package.mjs'))
    writeFileSync(join(directory, 'runtime', 'node', 'bin', 'node'), '#!/bin/sh\nexec node "$@"\n', { mode: 0o755 })
    writeFileSync(join(directory, 'share', 'build.json'), `${JSON.stringify({ schemaVersion: 1, version, dshVersion: 'test', node: 'test', target: 'linux-x64' })}\n`)
    for (const [path, content] of Object.entries(extra)) {
      mkdirSync(join(directory, path, '..'), { recursive: true })
      writeFileSync(join(directory, path), content)
    }
    const manifest = spawnSync(process.execPath, [buildTool, 'manifest', directory], { encoding: 'utf8' })
    assert.equal(manifest.status, 0, manifest.stderr)
    const archive = join(root, `${name}.tar.zst`)
    const packed = spawnSync(process.execPath, [buildTool, 'package', directory, '--out', archive], { encoding: 'utf8' })
    assert.equal(packed.status, 0, packed.stderr)
    // payload 是包的内容；bytes 是打包工具报出来的字节数（数字），两者别混。
    return { archive, payload: readFileSync(archive), ...JSON.parse(packed.stdout) }
  }
  const good = makePackage('good')
  const evil = makePackage('evil', { extra: { 'bin/evil': 'echo pwned\n' } })

  const routes = new Map()
  const server = createServer({ key: readFileSync(certKey), cert: readFileSync(cert) }, (request, response) => {
    const body = routes.get(request.url)
    if (!Buffer.isBuffer(body)) { response.writeHead(404); response.end('not found'); return }
    response.writeHead(200, { 'content-length': body.length, 'content-type': 'application/octet-stream' })
    response.end(body)
  })
  const origin = await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`https://127.0.0.1:${server.address().port}`)))
  const baseURL = `${origin}/${REPO}/releases/download`

  const config = join(root, 'publisher.json')
  writeFileSync(config, `${JSON.stringify({ schemaVersion: 1, baseURL, distribution: 'tokenworks-runtime', channel: 'stable', publicKey: raw })}\n`)
  const key = createPrivateKey(readFileSync(keyFile, 'utf8'))
  const sign_ = (version, digests, channel = version.includes('-') ? 'development' : 'stable') => {
    const out = join(root, `signed-${version}-${channel}`)
    const result = spawnSync(process.execPath, [manifestTool, '--version', version, '--key', keyFile, '--file-name', `tokenworks-runtime-${version}-linux-x64.tar.zst`,
      '--bytes', String(digests.bytes), '--sha256', digests.sha256, '--sha512', digests.sha512, '--out', out], { encoding: 'utf8', env: { ...process.env, TOKENWORKS_RUNTIME_UPDATES_CONFIG: config } })
    assert.equal(result.status, 0, result.stderr)
    return { manifest: readFileSync(join(out, 'latest-runtime-linux-x64.json')), signature: readFileSync(join(out, 'latest-runtime-linux-x64.json.sig')) }
  }
  /** 用测试私钥直接签一份改过的清单（改地址、改时间这类用例要它）。 */
  const reseal = document => {
    const body = Buffer.from(`${JSON.stringify(document, null, 2)}\n`)
    return { manifest: body, signature: Buffer.from(`${sign(null, body, key).toString('base64')}\n`) }
  }
  const publish = (channel, { manifest, signature }, archive = good, file = FILE) => {
    const prefix = `/${REPO}/releases/download/${channel}/`
    routes.set(`${prefix}latest-runtime-linux-x64.json`, manifest)
    routes.set(`${prefix}latest-runtime-linux-x64.json.sig`, signature)
    routes.set(`${prefix}${file}`, archive.payload)
    routes.set(`${prefix}${file}.sha256`, Buffer.from(`${archive.sha256}  ${file}\n`))
  }
  const signed = sign_(VERSION, good)
  publish('stable', signed)

  const run = async (args = [], env = {}) => {
    const home = mkdtempSync(join(root, 'home-'))
    const prefix = join(home, 'prefix')
    const result = await runProcess('bash', [installScript, ...args], {
      env: {
        // 安装脚本先看 TMPDIR 和前缀所在的磁盘够不够 2.6 GB；把 TMPDIR 指到夹具自己所在的盘（/tmp 常是受限的 tmpfs）。
        PATH: process.env.PATH, HOME: home, TMPDIR: root, CURL_CA_BUNDLE: cert,
        TOKENWORKS_BASE_URL: origin, TOKENWORKS_REPO: REPO, TOKENWORKS_UPDATE_PUBLIC_KEY: raw,
        TOKENWORKS_PREFIX: prefix, ...env,
      },
    })
    return { ...result, home, prefix }
  }
  const cleanup = () => {
    server.closeAllConnections?.()
    server.close()
    rmSync(root, { recursive: true, force: true })
  }
  return { root, raw, keyFile, config, origin, baseURL, good, evil, routes, signed, sign_, reseal, publish, run, makePackage, cleanup }
}

test('the one-line installer installs the signed latest release and the tree matches the package manifest', async () => {
  const f = await fixture()
  try {
    const result = await f.run()
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    assert.match(result.stdout, /清单签名有效/)
    assert.match(result.stdout, /摘要核对通过/)
    assert.equal(realpathSync(join(result.prefix, 'current')), join(result.prefix, 'versions', VERSION))
    // 启动器链接到 <前缀>/current/bin/tokenworks，realpath 解析到版本目录。
    assert.equal(realpathSync(join(result.home, '.local', 'bin', 'tokenworks')), join(result.prefix, 'versions', VERSION, 'bin', 'tokenworks'))
    const verified = await verifyPackageTree(join(result.prefix, 'versions', VERSION))
    assert.equal(verified.version, VERSION)
    assert.ok(verified.files >= 5)
    // 自定义前缀：提示带上 TOKENWORKS_PREFIX。
    assert.match(result.stdout, /TOKENWORKS_PREFIX=/)
  } finally { f.cleanup() }
})

test('a swapped package, a swapped checksum file, a swapped manifest and an expired manifest are all refused', async () => {
  const f = await fixture()
  try {
    // 清单与签名不动，换成别的包。
    f.routes.set(`/${REPO}/releases/download/stable/${FILE}`, f.evil.payload)
    const swapped = await f.run()
    assert.notEqual(swapped.status, 0, '换成别的包应被拒绝')
    assert.match(swapped.stderr, /与清单不一致/)
    assert.equal(existsSync(join(swapped.prefix, 'current')), false, '被拒绝的安装不切换 current')
    assert.equal(existsSync(join(swapped.prefix, 'versions', VERSION)), false, '被拒绝的安装不写版本目录')

    // 再把 .sha256 也换成新包的：清单里的摘要才是准的，校验文件说了不算。
    f.routes.set(`/${REPO}/releases/download/stable/${FILE}.sha256`, Buffer.from(`${f.evil.sha256}  ${FILE}\n`))
    const sidecar = await f.run()
    assert.notEqual(sidecar.status, 0, '只换 .sha256 应被拒绝')
    assert.match(sidecar.stderr, /与清单不一致/)

    // 换清单不换签名。
    const forged = Buffer.from(f.signed.manifest.toString().replace(`"version": "${VERSION}"`, '"version": "0.3.9"'))
    f.routes.set(`/${REPO}/releases/download/stable/latest-runtime-linux-x64.json`, forged)
    const unsigned = await f.run()
    assert.notEqual(unsigned.status, 0, '签名对不上的清单应被拒绝')
    assert.match(unsigned.stderr, /签名无效/)

    // 过期清单（用测试私钥正经签的，只是已经过期）。
    const expired = JSON.parse(f.signed.manifest.toString())
    expired.publishedAt = '2025-01-01T00:00:00Z'
    expired.expiresAt = '2025-04-01T00:00:00Z'
    f.publish('stable', f.reseal(expired))
    const stale = await f.run()
    assert.notEqual(stale.status, 0, '过期清单应被拒绝')
    assert.match(stale.stderr, /已过期/)
  } finally { f.cleanup() }
})

test('a mirror without its own public key, a plain-http source, a foreign artifact URL, another channel and a version pin are refused', async () => {
  const f = await fixture()
  try {
    const noKey = await f.run([], { TOKENWORKS_UPDATE_PUBLIC_KEY: '' })
    assert.notEqual(noKey.status, 0, '自定义发行源不给公钥应被拒绝')
    assert.match(noKey.stderr, /公钥/)

    const plain = await f.run([], { TOKENWORKS_BASE_URL: f.origin.replace('https://', 'http://') })
    assert.notEqual(plain.status, 0, 'http 发行源应被拒绝')
    assert.match(plain.stderr, /https/)

    // 签名有效，但产物地址指向别的站点。
    const foreign = JSON.parse(f.signed.manifest.toString())
    foreign.artifacts[0].url = `https://evil.example/${FILE}`
    foreign.artifacts[0].sha256Url = `https://evil.example/${FILE}.sha256`
    f.publish('stable', f.reseal(foreign))
    const elsewhere = await f.run()
    assert.notEqual(elsewhere.status, 0, '产物地址不在发行源下应被拒绝')
    assert.match(elsewhere.stderr, /下载地址/)

    // stable 路径上放 development 的清单。
    f.publish('stable', f.sign_('0.3.4-test.20261220.1', f.good, 'development'))
    const wrongChannel = await f.run()
    assert.notEqual(wrongChannel.status, 0, '渠道不符的清单应被拒绝')
    assert.match(wrongChannel.stderr, /渠道/)

    // 指定版本与清单不符。
    f.publish('stable', f.signed)
    const pinned = await f.run(['--version', '0.3.2'])
    assert.notEqual(pinned.status, 0, '版本与清单不符应被拒绝')
    assert.match(pinned.stderr, /不是指定的/)
  } finally { f.cleanup() }
})

test('the development channel installs a test package', async () => {
  const f = await fixture()
  try {
    const version = '0.3.4-test.20261220.1'
    const file = `tokenworks-runtime-${version}-linux-x64.tar.zst`
    const archive = f.makePackage('test', { version })
    f.publish('development', f.sign_(version, archive, 'development'), archive, file)
    const result = await f.run(['--channel', 'development'])
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    assert.equal(realpathSync(join(result.prefix, 'current')), join(result.prefix, 'versions', version))
  } finally { f.cleanup() }
})

test('the packaged installer refuses a package whose contents drifted from its own manifest', async () => {
  const f = await fixture()
  try {
    const home = mkdtempSync(join(f.root, 'manual-'))
    const prefix = join(home, 'prefix')
    const manual = await runProcess('sh', [packagedInstaller, f.good.archive, prefix], { env: { PATH: process.env.PATH, HOME: home, TMPDIR: f.root } })
    assert.equal(manual.status, 0, `${manual.stdout}\n${manual.stderr}`)
    assert.match(manual.stdout, /清单核对通过/)
    assert.equal(realpathSync(join(prefix, 'current')), join(prefix, 'versions', VERSION))
    assert.equal(statSync(join(prefix, 'versions', VERSION, 'bin', 'tokenworks.mjs')).isFile(), true)

    // 清单生成之后又往包里塞了一个文件：包内清单不认。打包工具自己会拒绝出这种包（package 会逐文件核对），
    // 所以这里直接用 tar 打一个「清单与内容对不上」的包，专门验证安装脚本。
    const directory = join(f.root, 'drift')
    cpSync(join(f.root, 'good'), directory, { recursive: true })
    writeFileSync(join(directory, 'bin', 'sneaky'), 'echo pwned\n')
    const packed = spawnSync('tar', ['--zstd', '-cf', join(f.root, 'drift.tar.zst'), '-C', directory, '.'], { encoding: 'utf8' })
    assert.equal(packed.status, 0, packed.stderr)
    const drift = await runProcess('sh', [packagedInstaller, join(f.root, 'drift.tar.zst'), join(home, 'drift')], { env: { PATH: process.env.PATH, HOME: home, TMPDIR: f.root } })
    assert.notEqual(drift.status, 0, '清单外文件应被拒绝')
    assert.match(drift.stderr, /清单外/)
    assert.equal(existsSync(join(home, 'drift', 'current')), false, '被拒绝的安装不切换 current')
    assert.equal(existsSync(join(home, 'drift', 'versions', VERSION)), false)
  } finally { f.cleanup() }
})

test('the installer trusts the same publisher key and default source as the Runtime update config', () => {
  const publisher = JSON.parse(readFileSync(join(repo, 'edition/publisher/runtime-updates.json'), 'utf8'))
  const script = readFileSync(installScript, 'utf8')
  const constant = name => {
    const match = script.match(new RegExp(`^${name}=(?:'([^']*)'|"([^"]*)"|(\\S+))$`, 'm'))
    assert.ok(match !== null, `install.sh 里找不到 ${name}`)
    return match[1] ?? match[2] ?? match[3]
  }
  assert.equal(constant('DEFAULT_PUBLIC_KEY'), publisher.publicKey, 'install.sh 内置的更新公钥要与 edition/publisher/runtime-updates.json 一致')
  assert.equal(`${constant('DEFAULT_BASE_URL')}/${constant('DEFAULT_REPO')}/releases/download`, publisher.baseURL.replace(/\/+$/, ''))
  assert.equal(publisher.distribution, 'tokenworks-runtime')
  assert.equal(publisher.channel, 'stable')
  // 包里的 share/runtime-updates.json 由 build-runtime.mjs 从同一个文件复制，tokenworks update 读的就是它（runtime-update.test.mjs）。
})
