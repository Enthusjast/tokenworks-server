// 用户自己装的 Qoder CLI 可能比词元工坊测试过的旧。读一次 `--version`，旧了就在页面上请用户更新，不阻止使用。
// 只在登录后调用：没同意使用 Qoder 之前，不运行用户电脑上的程序。
import { statSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { WORK_BASE, childEnvironment, workPrefix } from './one-shot.js'

const parse = value => /^v?(\d+)\.(\d+)\.(\d+)(?!\d)/.exec(String(value).trim())?.slice(1).map(Number)
/** a 比 b 旧。读不懂的版本当作不旧，不打扰用户。 */
export function isOlder(a, b) {
  const left = parse(a), right = parse(b)
  if (!left || !right) return false
  const at = left.findIndex((part, index) => part !== right[index])
  return at >= 0 && left[at] < right[at]
}

export function createVersionCheck({ subprocess, configDir, tested, limitMs = 10_000 }) {
  const known = new Map() // 文件（路径、修改时间、大小）→ 版本；用户更新后文件变了，会重新读
  const reading = new Map()
  const stop = new AbortController()
  const keyOf = path => { try { const { mtimeMs, size } = statSync(path); return `${path}\n${mtimeMs}\n${size}` } catch { return undefined } }

  async function read(path) {
    const work = await mkdtemp(join(WORK_BASE, workPrefix(configDir)))
    try {
      // CLI 启动会写日志，指到临时目录里。
      const child = subprocess.spawn({
        argv: [path, '--version'], cwd: work, graceMs: 1_000, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(limitMs)]),
        stdio: { stdin: { data: '' }, stdout: 'pipe', stderr: { maxBytes: 1024 } },
        env: { ...childEnvironment(join(work, 'config')), TMPDIR: work, TMP: work, TEMP: work },
      })
      let output = ''
      child.stdout.on('data', data => { if (output.length < 1024) output += data })
      const { exitCode } = await child.done
      return exitCode === 0 ? parse(output)?.join('.') : undefined
    } finally { await rm(work, { recursive: true, force: true, maxRetries: 10 }).catch(() => {}) }
  }

  return {
    /** 读一次版本，同一个文件只读一次。读不到不报错。 */
    async check(path) {
      const key = path && keyOf(path)
      if (!key || known.has(key) || stop.signal.aborted) return
      if (!reading.has(key)) reading.set(key, read(path).catch(() => undefined).then(version => { known.set(key, version); reading.delete(key) }))
      await reading.get(key)
    },
    /** 已知比测试过的版本旧时返回 { version, tested }，否则返回 undefined。 */
    outdated(path) {
      const version = path && known.get(keyOf(path))
      return isOlder(version, tested) ? { version, tested } : undefined
    },
    async stop() { stop.abort(); await Promise.all(reading.values()) },
  }
}
