// 在后台运行 qodercn login。登录页由 Qoder CLI 自己打开（传了 onLink 时由调用方打开），凭据也由它保存；这里只看有没有给出登录链接、是否成功结束。
// 文档：https://docs.qoder.cn/cli/acp “启动浏览器登录流程，打印登录 URL，并在可用时自动打开浏览器”。
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { WORK_BASE, childEnvironment, workPrefix } from './one-shot.js'

const LIMIT_MS = 15 * 60_000
const GRACE_MS = 2_000

/** 只认 Qoder 自己网站的 https 链接，其他链接不打开。 */
export function isQoderLink(value) {
  try {
    const { protocol, hostname, username, password } = new URL(value)
    return protocol === 'https:' && !username && !password && /(^|\.)qoder\.(cn|com)$/.test(hostname)
  } catch { return false }
}

/**
 * @param onLink 找到登录链接时调用一次。传了它，CLI 就只打印链接、不开浏览器。
 * @returns {{ link(): string | undefined, ready: Promise<boolean>, done: Promise<'ok' | 'failed' | 'unavailable' | 'stopped'>, stop(): Promise<void> }}
 *   link   登录链接，可能含一次性参数：只留在内存里，不记录、不发给页面
 *   ready  已给出链接、已结束（值为 true），或等了 waitMs
 *   done   unavailable 表示登录没能开始（没给链接就退出），应改用终端
 */
export function startBrowserLogin({ subprocess, cliPath, configDir, onLink, waitMs = 4_000, quickMs = 3_000, limitMs = LIMIT_MS }) {
  const stop = new AbortController()
  let link, stopped = false, markReady
  const ready = new Promise(resolve => { markReady = resolve })
  const wait = setTimeout(markReady, waitMs, false)

  const scan = stream => {
    let tail = ''
    stream.setEncoding('utf8')
    stream.on('data', text => {
      if (link) return
      // 去掉颜色等终端控制符；链接后面有空白才算完整。
      tail = (tail + text).slice(-16_384)
      const plain = tail.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
      link = [...plain.matchAll(/(https:\/\/[^\s"'<>]+)[\s"'<>]/g)].map(match => match[1]).find(isQoderLink)
      if (link) { tail = ''; onLink?.(link); markReady(false) }
    })
    stream.on('error', () => {})
  }

  const run = async () => {
    const started = Date.now()
    let work, limit
    try {
      work = await mkdtemp(join(WORK_BASE, workPrefix(configDir)))
      if (stopped) return 'stopped'
      const child = subprocess.spawn({
        argv: [cliPath, 'login'], cwd: work, graceMs: GRACE_MS, signal: stop.signal,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
        env: { ...childEnvironment(configDir), TMPDIR: work, TMP: work, TEMP: work,
          // 文档写明的无图形界面标记：https://docs.qoder.cn/cli/authentication “无法自动打开浏览器时”。
          ...(onLink ? { BROWSER: 'www-browser' } : {}) },
      })
      limit = setTimeout(() => stop.abort(), limitMs)
      scan(child.stdout)
      scan(child.stderr)
      let exit
      try { exit = await child.done } finally {
        child.terminate()
        await child.waitForExit(AbortSignal.timeout(GRACE_MS * 3)).catch(() => false)
      }
      if (stopped) return 'stopped'
      // 没给链接就马上“成功”，多半是命令需要终端才能用，不能当作已登录。
      const reached = link !== undefined || Date.now() - started >= quickMs
      if (exit.exitCode === 0 && reached) return 'ok'
      return link || stop.signal.aborted ? 'failed' : 'unavailable'
    } catch { return stopped ? 'stopped' : 'unavailable' } finally {
      clearTimeout(limit)
      link = undefined
      if (work) await rm(work, { recursive: true, force: true, maxRetries: 10 }).catch(() => {})
    }
  }
  const done = run().finally(() => { clearTimeout(wait); markReady(true) })
  return {
    link: () => link, ready, done,
    async stop() { stopped = true; stop.abort(); await done },
  }
}
