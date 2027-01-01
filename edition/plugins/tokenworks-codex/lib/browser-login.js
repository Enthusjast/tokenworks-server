// 在后台运行 `codex login`（隔离 CODEX_HOME）完成浏览器登录，不打开终端窗口，也不让用户复制命令。
// 凭据完全由官方 Codex CLI 写入隔离的 CODEX_HOME；插件只提取白名单登录链接交给浏览器打开。
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const LIMIT_MS = 15 * 60_000
const GRACE_MS = 2_000

const SAFE_ENV_KEYS = [
  'PATH', 'Path', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'SHELL',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'DISPLAY', 'WAYLAND_DISPLAY',
  'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SystemRoot', 'ComSpec', 'PATHEXT', 'WINDIR',
]

/** 最小化登录子进程环境：清空宿主 OPENAI_API_KEY / NODE_OPTIONS / 代理等变量，仅保留隔离 CODEX_HOME 与系统基础项。 */
export function loginEnvironment(work, codexHome, { parent = process.env, platform = process.platform, suppressBrowser = false } = {}) {
  const env = Object.fromEntries(Object.keys(parent).map(key => [key, undefined]))
  for (const key of SAFE_ENV_KEYS) {
    if (parent[key] !== undefined) env[key] = parent[key]
  }
  if (!env.PATH && !env.Path) env.PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'
  env.CODEX_HOME = codexHome
  env.TMPDIR = work
  env.TMP = work
  env.TEMP = work
  if (suppressBrowser) env.BROWSER = platform === 'win32' ? 'www-browser' : '/usr/bin/true'
  return env
}

/** 只认 OpenAI 官方登录域名的 https 链接，其他链接一律不打开。 */
export function isOpenAiAuthLink(value) {
  try {
    const { protocol, hostname, username, password } = new URL(value)
    return protocol === 'https:' && !username && !password && hostname === 'auth.openai.com'
  } catch {
    return false
  }
}

/**
 * 在后台启动 `codex login`（无 TTY，隔离 CODEX_HOME），扫描输出中的白名单 OpenAI OAuth 链接并交给调用方打开浏览器。
 * @returns {{ link(): string | undefined, ready: Promise<boolean>, done: Promise<'ok' | 'failed' | 'unavailable' | 'stopped'>, stop(): Promise<void> }}
 */
export function startBrowserLogin({
  subprocess,
  codexCliPath,
  codexHome,
  onLink,
  platform = process.platform,
  parentEnv = process.env,
  waitMs = 4_000,
  limitMs = LIMIT_MS,
}) {
  const stop = new AbortController()
  let link
  let activeChild
  let stopped = false
  let markReady
  const ready = new Promise(resolve => { markReady = resolve })
  const wait = setTimeout(markReady, waitMs, false)

  const scan = stream => {
    if (!stream?.on) return
    let tail = ''
    stream.setEncoding?.('utf8')
    stream.on('data', chunk => {
      // 取消或超时后绝不再触发打开浏览器。
      if (link || stopped || stop.signal.aborted) return
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      tail = (tail + text).slice(-16_384)
      const plain = tail
        .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
        .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
      // 只接受以空白或换行结束的完整链接，仅在本次登录期间保存在内存中。
      link = [...plain.matchAll(/(https:\/\/[^\s"'<>]+)[\s"'<>]/g)]
        .map(match => match[1])
        .find(isOpenAiAuthLink)
      if (link && !stopped && !stop.signal.aborted) {
        tail = ''
        onLink?.(link)
        markReady(false)
      }
    })
    stream.on('error', () => {})
  }

  const run = async () => {
    let work
    let limit
    try {
      await mkdir(codexHome, { recursive: true, mode: 0o700 })
      work = await mkdtemp(join(tmpdir(), 'tw-codex-login-'))
      if (stopped) return 'stopped'
      const child = subprocess.spawn({
        argv: [codexCliPath, 'login'],
        cwd: work,
        graceMs: GRACE_MS,
        signal: stop.signal,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
        env: loginEnvironment(work, codexHome, { parent: parentEnv, platform, suppressBrowser: Boolean(onLink) }),
      })
      activeChild = child
      limit = setTimeout(() => stop.abort(), limitMs)
      scan(child.stdout)
      scan(child.stderr)
      let exit
      try {
        exit = await child.done
      } finally {
        child.terminate()
        await child.waitForExit(AbortSignal.timeout(GRACE_MS * 3)).catch(() => false)
      }
      if (stopped) return 'stopped'
      // 超时中止优先判定失败，绝不能把超时后 0 退出误判为登录成功。
      if (stop.signal.aborted) return 'failed'
      // 必须实际抓到白名单登录链接且进程 0 退出才视为可能成功（上层再复核真实登录态）。
      if (exit.exitCode === 0 && link !== undefined) return 'ok'
      return link ? 'failed' : 'unavailable'
    } catch {
      return stopped ? 'stopped' : 'unavailable'
    } finally {
      clearTimeout(limit)
      activeChild = undefined
      link = undefined
      if (work) await rm(work, { recursive: true, force: true, maxRetries: 10 }).catch(() => {})
    }
  }

  const done = run().finally(() => {
    clearTimeout(wait)
    markReady(true)
  })
  return {
    link: () => link,
    ready,
    done,
    async stop() {
      stopped = true
      stop.abort()
      activeChild?.terminate?.()
      await done
    },
  }
}
