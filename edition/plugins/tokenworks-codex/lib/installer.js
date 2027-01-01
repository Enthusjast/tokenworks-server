// 一键安装 Codex ACP 适配器与 Codex CLI（锁定版本 + --ignore-scripts，安装到独立目录 ~/.tw-codex-tools，不修改用户 PATH）。
import { accessSync, constants, statSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'

export const ADAPTER_PKG = '@agentclientprotocol/codex-acp@2.18.0'
export const CODEX_PKG = '@openai/codex@0.180.0'

function isRunnable(file, platform = process.platform) {
  try {
    accessSync(file, platform === 'win32' ? constants.R_OK : constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

export function findNpm(env = process.env, platform = process.platform, execPath = process.execPath) {
  const names = platform === 'win32' ? ['npm.cmd', 'npm.exe'] : ['npm']
  const pathValue = env.PATH ?? (platform === 'win32' ? env.Path : undefined) ?? ''
  const fromPath = pathValue.split(delimiter).filter(isAbsolute)
  const usual = platform === 'win32'
    ? [
        join(env.ProgramFiles ?? 'C:\\Program Files', 'nodejs'),
        ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Programs', 'nodejs')] : []),
        ...(env.NVM_SYMLINK ? [env.NVM_SYMLINK] : []),
        ...(execPath ? [dirname(execPath)] : []),
      ]
    : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
  for (const dir of [...usual, ...fromPath]) {
    for (const name of names) {
      const full = join(dir, name)
      if (isRunnable(full, platform)) return full
    }
  }
  return ''
}

/** Windows 上直接 spawn .cmd 会触发 EINVAL；优先用同目录 node.exe + npm-cli.js，找不到时退回 cmd.exe /d /c。 */
export function npmSpawnArgv(npm, args, platform = process.platform, env = process.env) {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(npm)) {
    const dir = dirname(npm)
    const nodeExe = join(dir, 'node.exe')
    const npmCli = join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
    if (isRunnable(nodeExe, 'win32') && isRunnable(npmCli, 'win32')) {
      return [nodeExe, npmCli, ...args]
    }
    return [env.ComSpec ?? 'cmd.exe', '/d', '/c', npm, ...args]
  }
  return [npm, ...args]
}

export function createInstaller({
  root = join(homedir(), '.tw-codex-tools'),
  subprocess,
  platform = process.platform,
  npmPath = () => findNpm(process.env, platform),
  onDone = () => {},
}) {
  let job
  let failed

  const adapterPath = () => {
    const file = join(root, 'node_modules', '@agentclientprotocol', 'codex-acp', 'dist', 'index.js')
    try { return statSync(file).isFile() ? file : '' } catch { return '' }
  }

  async function runInstall(signal) {
    const npm = npmPath()
    if (!npm) throw new Error('no_npm')
    await mkdir(root, { recursive: true, mode: 0o700 })
    const child = subprocess.spawn({
      argv: npmSpawnArgv(npm, ['install', '--prefix', root, '--ignore-scripts', ADAPTER_PKG, CODEX_PKG], platform),
      cwd: root,
      graceMs: 2_000,
      signal,
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: { maxBytes: 2048 } },
    })
    const { exitCode } = await child.done
    signal.throwIfAborted()
    if (exitCode !== 0 || !adapterPath()) throw new Error('failed')
  }

  const stop = async () => {
    job?.controller.abort()
    await job?.done
  }

  return {
    adapterPath,
    state: () => ({
      available: Boolean(npmPath()),
      ...(job ? { stage: job.stage } : {}),
      ...(failed ? { failed } : {}),
    }),
    start() {
      if (job) return
      failed = undefined
      const mine = job = { controller: new AbortController(), stage: 'installing' }
      mine.done = runInstall(mine.controller.signal).then(() => true, error => {
        if (!mine.controller.signal.aborted) failed = error?.message === 'no_npm' ? 'no_npm' : 'failed'
        return false
      }).then(ok => {
        job = undefined
        if (ok) onDone()
      })
    },
    stop,
  }
}
