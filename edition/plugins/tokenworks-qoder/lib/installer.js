// 替用户安装 Qoder CLI：用户在页面上点了“下载并安装”才开始。
// 从 Qoder 官方地址下载锁定的版本，核对大小和 SHA-256 后解压到词元工坊自己的目录。
// 插件只需要 qoderclicn 这一个程序，所以不运行官方安装脚本，也不运行 `qoderclicn install`：不改用户的 PATH，不写 ~/.qoder-cn。
// 目录在登录目录旁边（<DSH_HOME>/plugins/tokenworks-qoder-cli），关闭 Qoder 只删登录，不用重新下载。
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, readdirSync } from 'node:fs'
import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import { release } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { childEnvironment } from './one-shot.js'
import { isRunnable } from './sign-in.js'

/** 换版本时：从 https://static.qoder.com.cn/qoder-cli-cn/channels/<版本>/manifest.json 取地址和校验值，重新核实 README 里的真实 CLI 结果。 */
export const CLI_VERSION = '1.2.7'
const BASE = `https://static.qoder.com.cn/qoder-cli-cn/releases/${CLI_VERSION}`
export const PACKAGES = Object.freeze({
  'darwin-arm64': { url: `${BASE}/qoderclicn-darwin-arm64.tar.gz`, size: 85_358_283, sha256: '3ca8f897d8ab7af691b8fa35ca68c79ce8f25ec3cec5e0bbe955632880d4732a' },
  'linux-x64': { url: `${BASE}/qoderclicn-linux-x64.tar.gz`, size: 96_131_687, sha256: 'f6616fcec55fda31d18a58cad45661fad13196d21f5571e2e438326cd7becf0a' },
  // 清单里写明要 Windows 10 1809（17763）以上；更旧的系统只给安装说明。
  'win32-x64': { url: `${BASE}/qoderclicn-windows-x64.zip`, size: 115_234_062, sha256: '39d600a78c40b58a4d9aa55667de4ef66c9973160f1ccd968c04b92ae070c649', minBuild: 17_763 },
})
const VERSION_DIR = /^(\d+)\.(\d+)\.(\d+)$/
const PARTIAL = '.partial-'
const RETRY = { recursive: true, force: true, maxRetries: 10 }

/** code：offline | damaged | space | blocked | failed，页面按它说明原因。 */
class InstallError extends Error {
  constructor(code) { super(code); this.code = code }
}

export function packageFor(platform = process.platform, arch = process.arch, build = Number(release().split('.')[2])) {
  const found = PACKAGES[`${platform}-${arch}`]
  return found?.minBuild && !(build >= found.minBuild) ? undefined : found
}

export function createInstaller({ root, subprocess, platform = process.platform, source = packageFor(platform), version = CLI_VERSION, fetch = globalThis.fetch, stallMs = 60_000, onDone = () => {} }) {
  const program = platform === 'win32' ? 'qoderclicn.exe' : 'qoderclicn'
  let job, failed

  /** 已经装好的程序；先用锁定的版本，没有时用以前装的最新一个。 */
  function path() {
    let names
    try { names = readdirSync(root) } catch { return '' }
    const versions = names.map(name => VERSION_DIR.exec(name)).filter(Boolean).sort((a, b) => b[1] - a[1] || b[2] - a[2] || b[3] - a[3]).map(match => match[0])
    return [version, ...versions].map(name => join(root, name, program)).find(file => isRunnable(file, platform)) ?? ''
  }

  async function run(argv, cwd, signal, env) {
    const child = subprocess.spawn({ argv, cwd, stdio: { stdin: { data: '' }, stdout: 'pipe', stderr: { maxBytes: 1024 } }, graceMs: 1_000, signal, ...(env ? { env } : {}) })
    let output = ''
    child.stdout.on('data', data => { if (output.length < 1024) output += data })
    const { exitCode } = await child.done
    signal.throwIfAborted()
    return { exitCode, output }
  }

  async function download(file, mine, signal) {
    // 只在一段时间完全没有数据时放弃，慢网络可以慢慢下。
    const stalled = new AbortController()
    let timer
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => stalled.abort(), stallMs) }
    alive()
    const hash = createHash('sha256')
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
          mine.percent = Math.floor(size / source.size * 100)
          yield chunk
        }
      }, createWriteStream(file, { flags: 'wx', mode: 0o600 }))
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof InstallError || ['ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'EDQUOT'].includes(error?.code)) throw error
      throw new InstallError('offline')
    } finally { clearTimeout(timer) }
    if (size !== source.size || hash.digest('hex') !== source.sha256) throw new InstallError('damaged')
  }

  async function install(mine, signal) {
    await mkdir(root, { recursive: true, mode: 0o700 })
    for (const name of await readdir(root)) if (name.startsWith(PARTIAL)) await rm(join(root, name), RETRY) // 上次异常退出留下的
    const work = join(root, `${PARTIAL}${randomUUID()}`)
    const files = join(work, version)
    try {
      await mkdir(files, { recursive: true, mode: 0o700 })
      await download(join(files, 'package'), mine, signal)
      mine.stage = 'unpacking'
      // 三个系统都自带 tar，Windows 的也能解 zip。用相对路径，避开它对中文路径的问题。
      const tar = platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : ['/usr/bin/tar', '/bin/tar'].find(file => isRunnable(file)) ?? 'tar'
      if ((await run([tar, '-xf', 'package'], files, signal)).exitCode !== 0) throw new InstallError('failed')
      await rm(join(files, 'package'), RETRY)
      // 真的运行一次：杀毒软件拦截或系统太旧时在这里就能发现。它会写日志，指到临时目录里。
      const check = await run([join(files, program), '--version'], work, signal, childEnvironment(join(work, 'config'))).catch(error => { signal.throwIfAborted(); throw new InstallError(error?.code === 'ENOSPC' ? 'space' : 'blocked') })
      if (check.exitCode !== 0 || check.output.trim() !== version) throw new InstallError('blocked')
      const target = join(root, version)
      await rm(target, RETRY)
      await rename(files, target)
      for (const name of await readdir(root)) if (VERSION_DIR.test(name) && name !== version) await rm(join(root, name), RETRY).catch(() => {})
    } finally { await rm(work, RETRY).catch(() => {}) }
  }

  const stop = async () => { job?.controller.abort(); await job?.done }
  return {
    path,
    /** 给页面看的状态；这个系统没有可下载的包时返回 undefined。 */
    state: () => !source ? undefined : { version, size: source.size, ...(job ? { stage: job.stage, percent: job.percent } : {}), ...(failed ? { failed } : {}) },
    /** 开始安装，不等它完成；连点只算一次。 */
    start() {
      if (job || !source) return
      failed = undefined
      const mine = job = { controller: new AbortController(), stage: 'downloading', percent: 0 }
      mine.done = install(mine, mine.controller.signal).then(() => true, error => {
        if (!mine.controller.signal.aborted) failed = error instanceof InstallError ? error.code : ['ENOSPC', 'EDQUOT'].includes(error?.code) ? 'space' : 'failed'
        return false
      }).then(ok => { job = undefined; if (ok) onDone() })
    },
    stop,
    async remove() { await stop(); failed = undefined; await rm(root, RETRY) },
  }
}
