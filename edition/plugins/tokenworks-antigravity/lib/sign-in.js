// Antigravity CLI 查找与登录状态管理。
// 登录完全由官方 `agy login` 或本地已登录态完成；插件绝不读取、复制或导出 OS 钥匙串凭据或 OAuth token。
import { randomUUID } from 'node:crypto'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'

const MARKER = '.tokenworks-signed-in'
const EXPIRED = '.tokenworks-expired'
const SCRIPT = /^sign-in-[\da-f-]+\.command$/

export function isRunnable(path, platform = process.platform) {
  if (platform === 'win32' && !/\.(exe|cmd)$/i.test(path)) return false
  try {
    accessSync(path, platform === 'win32' ? constants.R_OK : constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

export function findCli(configuredPath, env = process.env, home = homedir(), platform = process.platform) {
  if (typeof configuredPath === 'string' && configuredPath.trim()) {
    return configuredPath.trim()
  }
  const pathValue = env.PATH ?? (platform === 'win32' ? env.Path : undefined) ?? ''
  const fromPath = pathValue.split(delimiter).filter(isAbsolute)
  const names = platform === 'win32' ? ['agy.exe', 'agy.cmd', 'antigravity.exe'] : ['agy']
  const usual = platform === 'win32'
    ? [
        ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'agy', 'bin')] : []),
        join(home, '.local', 'bin'),
      ]
    : ['/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin')]
  for (const dir of [...fromPath, ...usual]) {
    for (const bin of names) {
      const full = join(dir, bin)
      if (isRunnable(full, platform)) return full
    }
  }
  return ''
}

const quote = value => `'${String(value).replaceAll('\'', '\'\\\'\'')}'`

export function createSignIn(root) {
  const marker = join(root, MARKER)
  const expired = join(root, EXPIRED)
  let queue = Promise.resolve()
  let generation = 0
  const serialize = fn => {
    const next = queue.then(fn, fn)
    queue = next.catch(() => {})
    return next
  }

  const clearScriptsNow = async () => {
    const entries = await readdir(root).catch(() => [])
    for (const name of entries) {
      if (SCRIPT.test(name)) await rm(join(root, name), { force: true }).catch(() => {})
    }
  }

  return {
    done: () => existsSync(marker),
    expired: () => existsSync(expired),
    complete(shouldCommit) {
      const gen = generation
      return serialize(async () => {
        if (gen !== generation || (shouldCommit && !shouldCommit())) return false
        await mkdir(root, { recursive: true, mode: 0o700 })
        if (gen !== generation || (shouldCommit && !shouldCommit())) return false
        await writeFile(marker, '', { mode: 0o600 })
        await rm(expired, { force: true }).catch(() => {})
        await clearScriptsNow()
        return true
      })
    },
    expire() {
      const gen = generation
      return serialize(async () => {
        if (gen !== generation) return
        await rename(marker, expired).catch(() => {})
      })
    },
    clear() {
      generation += 1
      return serialize(async () => {
        await clearScriptsNow()
        await rm(marker, { force: true }).catch(() => {})
        await rm(expired, { force: true }).catch(() => {})
      })
    },
    clearScripts() {
      return serialize(clearScriptsNow)
    },
    removeScript(script) {
      if (!script) return Promise.resolve()
      return serialize(() => rm(script, { force: true }).catch(() => {}))
    },
    settled() {
      return queue
    },
    /** 生成终端兜底登录脚本，调用官方 `agy login`；仅在退出码为 0 时写本地已登录标记。 */
    prepare(cliPath, say = {}) {
      const gen = generation
      return serialize(async () => {
        await mkdir(root, { recursive: true, mode: 0o700 })
        await clearScriptsNow()
        if (gen !== generation) return ''
        const script = join(root, `sign-in-${randomUUID()}.command`)
        const startMsg = say.start ?? 'Signing in to Antigravity CLI...'
        const okMsg = say.ok ?? 'Sign-in finished. You can close this window and return to TokenWorks.'
        const failMsg = say.failed ?? 'Sign-in did not finish. Please try again.'
        await writeFile(script, `#!/bin/sh
export AGY_CLI_DISABLE_AUTO_UPDATE=true
dir=${quote(root)}
clear
echo ${quote(startMsg)}
echo
${quote(cliPath)} login
code=$?
echo
if [ ! -e "$0" ]; then
  exit "$code"
elif [ "$code" = 0 ]; then
  : > "$dir/${MARKER}"
  rm -f -- "$dir/${EXPIRED}"
  echo ${quote(okMsg)}
  rm -f -- "$0"
else
  echo ${quote(failMsg)}
  rm -f -- "$0"
fi
`, { mode: 0o700 })
        return script
      })
    },
    command: script => `sh ${quote(script)}`,
    /** 浏览器登录已作为主路径；终端兜底不再调用 `open -a Terminal`，统一由界面提供可复制命令，避免 macOS 权限/沙盒拦截弹窗。 */
    openInTerminal() {
      return Promise.resolve(false)
    },
  }
}
