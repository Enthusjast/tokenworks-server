// Codex ACP 适配器与 CLI 查找、登录标记与终端登录脚本（CODEX_HOME 隔离，不读取任何凭据）。
import { randomUUID } from 'node:crypto'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'

const MARKER = '.tokenworks-signed-in'
const EXPIRED = '.tokenworks-expired'
const SCRIPT = /^sign-in-[\da-f-]+\.command$/

export const INSTALL_COMMAND = 'npm install --prefix "$HOME/.tw-codex-tools" --ignore-scripts @agentclientprotocol/codex-acp@2.18.0 @openai/codex@0.180.0'

export function installCommandFor(platform = process.platform) {
  return platform === 'win32'
    ? 'npm install --prefix "%USERPROFILE%\\.tw-codex-tools" --ignore-scripts @agentclientprotocol/codex-acp@2.18.0 @openai/codex@0.180.0'
    : INSTALL_COMMAND
}

export function defaultAdapterPath(home = homedir()) {
  return join(home, '.tw-codex-tools', 'node_modules', '@agentclientprotocol', 'codex-acp', 'dist', 'index.js')
}

export function defaultCodexHome(home = homedir()) {
  return join(home, '.tokenworks-codex-acp')
}

function isFile(path, exec = false) {
  try {
    accessSync(path, exec ? constants.X_OK : constants.R_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

export function findAdapter(configuredPath, home = homedir()) {
  if (typeof configuredPath === 'string' && configuredPath.trim()) {
    return isFile(configuredPath.trim(), false) ? configuredPath.trim() : ''
  }
  const candidate = defaultAdapterPath(home)
  return isFile(candidate, false) ? candidate : ''
}

export function findCodexCli(env = process.env, home = homedir(), platform = process.platform) {
  const names = platform === 'win32' ? ['codex.cmd', 'codex.exe'] : ['codex']
  const ownBin = join(home, '.tw-codex-tools', 'node_modules', '.bin')
  const pathValue = env.PATH ?? (platform === 'win32' ? env.Path : undefined) ?? ''
  const fromPath = pathValue.split(delimiter).filter(isAbsolute)
  const usual = platform === 'win32' ? [ownBin] : [ownBin, '/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin')]
  for (const dir of [...usual, ...fromPath]) {
    for (const name of names) {
      const full = join(dir, name)
      if (isFile(full, platform !== 'win32')) return full
    }
  }
  return ''
}

const quote = value => `'${String(value).replaceAll('\'', '\'\\\'\'')}'`

export function createSignIn(root, codexHome = defaultCodexHome()) {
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
    prepare(codexCliPath, say = {}) {
      const gen = generation
      return serialize(async () => {
        await mkdir(root, { recursive: true, mode: 0o700 })
        await mkdir(codexHome, { recursive: true, mode: 0o700 })
        await clearScriptsNow()
        if (gen !== generation) return ''
        const script = join(root, `sign-in-${randomUUID()}.command`)
        const startMsg = say.start ?? 'Signing in to Codex CLI (CODEX_HOME isolated)...'
        const okMsg = say.ok ?? 'Sign-in finished. You can close this window and return to TokenWorks.'
        const failMsg = say.failed ?? 'Sign-in did not finish. Please try again.'
        await writeFile(script, `#!/bin/sh
export CODEX_HOME=${quote(codexHome)}
dir=${quote(root)}
clear
echo ${quote(startMsg)}
echo
${quote(codexCliPath)} login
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
