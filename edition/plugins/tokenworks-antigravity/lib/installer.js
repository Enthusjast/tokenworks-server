// 一键下载并安装官方 Antigravity CLI 锁定版本：
// - 不执行任何远程安装脚本（curl | sh / install.cmd），不修改用户 PATH
// - 核对精确字节大小与官方 SHA-512（或自定义测试包 SHA-256）后落盘到插件独立目录（<root>-cli/<version>/）
// - macOS / Linux 为 tar.gz 归档（内含 antigravity），Windows 为独立可执行文件（antigravity.exe）
// - 运行校验时强制 AGY_CLI_DISABLE_AUTO_UPDATE=true
import { createHash, randomUUID } from 'node:crypto'
import { accessSync, constants, createWriteStream, readdirSync, statSync } from 'node:fs'
import { chmod, mkdir, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { childEnvironment } from './acp.js'

export const CLI_VERSION = '1.6.6'
const BUILD = '5246849309868032'
const BASE = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${CLI_VERSION}-${BUILD}`
export const PACKAGES = Object.freeze({
  'darwin-arm64': {
    url: `${BASE}/darwin-arm/cli_mac_arm64.tar.gz`,
    size: 114_308_573,
    sha512: '664171a394974cad3fe068cc7bb3b3885afe2e4faf3bb65f1f3c296b9d2d764a984d763c5d7920ad107ebd30a49f9fe58761222b8d0d5bc9c38315f2eb69af4c',
    binary: 'antigravity',
    archive: 'tar.gz',
  },
  'darwin-x64': {
    url: `${BASE}/darwin-x64/cli_mac_x64.tar.gz`,
    size: 122_829_226,
    sha512: '88f5fd32f372ec3e2dff68422e1348b72e645546c633e53828d42b2741ebdd8e6d4d16bd8e2907909337c3f6345aa9b96dadc840b4796867f7d5f292e9e651ea',
    binary: 'antigravity',
    archive: 'tar.gz',
  },
  'linux-x64': {
    url: `${BASE}/linux-x64/cli_linux_x64.tar.gz`,
    size: 134_035_597,
    sha512: 'c094bc26f28e5fe1808ad9dc68362cb1e3d3baa02ddbc7431da85aee76a240887556cb34f412810cc953851b32e5cb9667013795d574b1bcfbb637c89f49c96a',
    binary: 'antigravity',
    archive: 'tar.gz',
  },
  'linux-arm64': {
    url: `${BASE}/linux-arm/cli_linux_arm64.tar.gz`,
    size: 122_913_570,
    sha512: 'cadbc20a94043e7fd7d0c5441bdb98f8545171e8f9aa4f6cd68656278e12d6a9b1853928e26e334133bd6f0ecf25aaa74622f2f76960ee92f308c342e648e900',
    binary: 'antigravity',
    archive: 'tar.gz',
  },
  'win32-x64': {
    url: `${BASE}/windows-x64/cli_windows_x64.exe`,
    size: 335_930_880,
    sha512: 'd523075eb4d32d77123586ede7f22d1d806977f969ce946b13233463a182ac24a8530e1c5e320192fb5db1845870a292454eca1788b095656fd32d7af5026f1b',
    binary: 'antigravity.exe',
    archive: 'raw',
  },
  'win32-arm64': {
    url: `${BASE}/windows-arm/cli_windows_arm64.exe`,
    size: 311_770_320,
    sha512: '6c1cf8ff0cc304cf70dab97436275a5b61cf8b1d4caca8a943780278c897633c42bf29b19435b586a0dcd821ca941d963fbb5c8d96ab89cba927047c14eb3b48',
    binary: 'antigravity.exe',
    archive: 'raw',
  },
})

const VERSION_DIR = /^(\d+)\.(\d+)\.(\d+)$/
const PARTIAL = '.partial-'
const RETRY = { recursive: true, force: true, maxRetries: 10 }

class InstallError extends Error {
  constructor(code) { super(code); this.code = code }
}

function isRunnable(file, platform = process.platform) {
  try {
    accessSync(file, platform === 'win32' ? constants.R_OK : constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

export function packageFor(platform = process.platform, arch = process.arch) {
  return PACKAGES[`${platform}-${arch}`]
}

export function createInstaller({
  root,
  subprocess,
  platform = process.platform,
  arch = process.arch,
  source = packageFor(platform, arch),
  version = CLI_VERSION,
  fetch = globalThis.fetch,
  stallMs = 60_000,
  onDone = () => {},
}) {
  const binaryName = source?.binary ?? (platform === 'win32' ? 'antigravity.exe' : 'antigravity')
  let job
  let failed

  function path() {
    let names
    try { names = readdirSync(root) } catch { return '' }
    const versions = names
      .map(name => VERSION_DIR.exec(name))
      .filter(Boolean)
      .sort((a, b) => b[1] - a[1] || b[2] - a[2] || b[3] - a[3])
      .map(match => match[0])
    return [version, ...versions]
      .map(name => join(root, name, binaryName))
      .find(file => isRunnable(file, platform)) ?? ''
  }

  async function runCmd(argv, cwd, signal, env) {
    const child = subprocess.spawn({
      argv,
      cwd,
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: { maxBytes: 1024 } },
      graceMs: 1_000,
      signal,
      ...(env ? { env } : {}),
    })
    let output = ''
    child.stdout?.on('data', data => { if (output.length < 1024) output += String(data) })
    const { exitCode } = await child.done
    signal.throwIfAborted()
    return { exitCode, output }
  }

  async function download(file, mine, signal) {
    const stalled = new AbortController()
    let timer
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => stalled.abort(), stallMs) }
    alive()
    const algo = source.sha512 ? 'sha512' : 'sha256'
    const expectedHash = source.sha512 ?? source.sha256
    const hash = createHash(algo)
    let size = 0
    try {
      const response = await fetch(source.url, { signal: AbortSignal.any([signal, stalled.signal]), credentials: 'omit' })
      if (!response.ok || !response.body) throw new InstallError('offline')
      await pipeline(response.body, async function * (chunks) {
        for await (const chunk of chunks) {
          alive()
          size += chunk.length
          if (size > source.size) throw new InstallError('damaged')
          hash.update(chunk)
          mine.percent = Math.floor((size / source.size) * 100)
          yield chunk
        }
      }, createWriteStream(file, { flags: 'wx', mode: 0o600 }))
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof InstallError || ['ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'EDQUOT'].includes(error?.code)) throw error
      throw new InstallError('offline')
    } finally {
      clearTimeout(timer)
    }
    if (size !== source.size || hash.digest('hex') !== expectedHash) throw new InstallError('damaged')
  }

  async function install(mine, signal) {
    await mkdir(root, { recursive: true, mode: 0o700 })
    for (const name of await readdir(root)) {
      if (name.startsWith(PARTIAL)) await rm(join(root, name), RETRY)
    }
    const work = join(root, `${PARTIAL}${randomUUID()}`)
    const files = join(work, version)
    try {
      await mkdir(files, { recursive: true, mode: 0o700 })
      const bin = join(files, binaryName)
      const isRaw = source.archive === 'raw' || /\.exe$/i.test(source.url)
      if (isRaw) {
        await download(bin, mine, signal)
        mine.stage = 'unpacking'
      } else {
        await download(join(files, 'package.tar.gz'), mine, signal)
        mine.stage = 'unpacking'
        const tar = platform === 'win32'
          ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
          : ['/usr/bin/tar', '/bin/tar'].find(file => isRunnable(file)) ?? 'tar'
        if ((await runCmd([tar, '-xf', 'package.tar.gz'], files, signal)).exitCode !== 0) throw new InstallError('failed')
        await rm(join(files, 'package.tar.gz'), RETRY)
      }
      if (platform !== 'win32') await chmod(bin, 0o755).catch(() => {})
      const check = await runCmd([bin, '--version'], work, signal, childEnvironment(join(work, 'tmp')))
        .catch(error => {
          signal.throwIfAborted()
          throw new InstallError(error?.code === 'ENOSPC' ? 'space' : 'blocked')
        })
      if (check.exitCode !== 0) throw new InstallError('blocked')
      const target = join(root, version)
      await rm(target, RETRY)
      await rename(files, target)
      for (const name of await readdir(root)) {
        if (VERSION_DIR.test(name) && name !== version) await rm(join(root, name), RETRY).catch(() => {})
      }
    } finally {
      await rm(work, RETRY).catch(() => {})
    }
  }

  const stop = async () => {
    job?.controller.abort()
    await job?.done
  }

  return {
    path,
    state: () => !source ? undefined : {
      version,
      size: source.size,
      ...(job ? { stage: job.stage, percent: job.percent } : {}),
      ...(failed ? { failed } : {}),
    },
    start() {
      if (job || !source) return
      failed = undefined
      const mine = job = { controller: new AbortController(), stage: 'downloading', percent: 0 }
      mine.done = install(mine, mine.controller.signal).then(() => true, error => {
        if (!mine.controller.signal.aborted) {
          failed = error instanceof InstallError ? error.code : ['ENOSPC', 'EDQUOT'].includes(error?.code) ? 'space' : 'failed'
        }
        return false
      }).then(ok => {
        job = undefined
        if (ok) onDone()
      })
    },
    stop,
  }
}
