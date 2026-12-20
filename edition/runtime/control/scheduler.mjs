// 调度后端（Phase 9 / D）：控制面不直接管进程，只通过三种后端之一把实例拉起来、停下去。
//
// 不变量：
// 1. 控制面不碰实例的内部 RPC——只调 CLI 启动器、systemctl、podman；
// 2. 失败一律是 {ok:false, detail}，不抛：拉不起实例是业务结果，不是控制面的异常；
// 3. detail 只取 stderr 与退出码——`tokenworks start` 的 stdout 里有带 token 的启动地址，不能进任何记录；
// 4. 写进 systemd 单元的每个值（用户名、路径）都先过一遍：单元文件是 root 写、systemd 解析的，
//    值里混进换行或引号就能注入指令。
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { failure } from '../cli/lib/errors.mjs'
import { instanceEnv, validateInstanceId } from './layout.mjs'

/** 支持的调度后端。 */
export const SCHEDULER_BACKENDS = Object.freeze(['process', 'systemd', 'podman'])

/** 容器里 Runtime 监听的端口（宿主端口由实例的 port 决定）。 */
const CONTAINER_PORT = 3080

// systemd 的资源上限由配额推出来：每个并发 run 给 1 GiB 内存、32 个线程，实例自身再留 512 MiB / 64 个线程。
const BASE_MEMORY_BYTES = 512 * 1024 * 1024
const RUN_MEMORY_BYTES = 1024 * 1024 * 1024
const BASE_TASKS = 64
const RUN_TASKS = 32
const DEFAULT_MAX_CONCURRENT_RUNS = 2

const MAX_DETAIL = 2000

const SYSTEMD_USER = /^[A-Za-z_][A-Za-z0-9_.-]*\$?$/

function trimDetail(text) {
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text
}

/** 命令结果 → {ok, detail}：非零退出码或 spawn 失败都算不成功。 */
function outcome(result) {
  const spawned = result?.error === undefined || result?.error === null
  const ok = spawned && result?.status === 0
  return { ok, detail: detailOf(result) }
}

function detailOf(result) {
  if (result?.error !== undefined && result?.error !== null) {
    return trimDetail(`${result.error.code ?? 'spawn-failed'}: ${result.error.message ?? String(result.error)}`)
  }
  const stderr = typeof result?.stderr === 'string' ? result.stderr.trim() : ''
  if (stderr.length > 0) return trimDetail(stderr)
  return result?.status === 0 ? '' : `退出码 ${result?.status}`
}

function userOf(instance) {
  const userName = instance?.owner?.userName
  if (typeof userName !== 'string' || !SYSTEMD_USER.test(userName)) {
    throw failure('invalid-instance', `实例 ${instance?.id ?? '?'} 没有合法的 owner.userName，不能生成 systemd 单元`, { details: { id: instance?.id ?? null } })
  }
  return userName
}

/** 单元里的值：不允许控制字符、引号与反斜杠（systemd 用它们分词与转义）。 */
function unitValue(value, what) {
  if (typeof value !== 'string' || value.length === 0 || /[\u0000-\u001f"\\]/.test(value)) {
    throw failure('invalid-instance', `${what}不能写进 systemd 单元：${JSON.stringify(value ?? null)}`)
  }
  return value
}

function portOf(instance) {
  const port = instance?.port
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw failure('invalid-instance', `实例 ${instance?.id ?? '?'} 没有合法的端口，不能生成 podman 参数`, { details: { id: instance?.id ?? null, port: port ?? null } })
  }
  return port
}

function concurrentRunsOf(instance) {
  const value = instance?.quota?.maxConcurrentRuns
  if (value === undefined || value === null) return DEFAULT_MAX_CONCURRENT_RUNS
  if (!Number.isSafeInteger(value) || value < 0) {
    throw failure('invalid-instance', `实例 ${instance?.id ?? '?'} 的配额 maxConcurrentRuns 不合法`, { details: { id: instance?.id ?? null } })
  }
  return value
}

/** systemd 单元名。 */
export function unitName(id) {
  return `tokenworks-runtime@${validateInstanceId(id)}.service`
}

/** podman 容器名。 */
export function containerName(id) {
  return `tokenworks-${validateInstanceId(id)}`
}

/** 实例的启动器：`<实例前缀>/current/bin/tokenworks`（current 指向共享的某个版本目录）。 */
export function launcherPath(control, id) {
  return path.join(control.instance(id).prefix, 'current', 'bin', 'tokenworks')
}

/**
 * systemd 单元文本。
 * @param {object} instance 注册表里的实例记录
 * @param {ReturnType<import('./layout.mjs').resolveControl>} control
 */
export function unitFile(instance, control) {
  const id = validateInstanceId(instance?.id)
  const target = control.instance(id)
  const user = userOf(instance)
  const runs = concurrentRunsOf(instance)
  const launcher = unitValue(launcherPath(control, id), '启动器路径')
  const environment = instanceEnv(control, id)
  const lines = [
    '[Unit]',
    `Description=TokenWorks Runtime 实例 ${id}`,
    'After=network.target',
    '',
    '[Service]',
    'Type=simple',
    `User=${user}`,
    ...Object.entries(environment).map(([key, value]) => `Environment="${key}=${unitValue(value, `环境变量 ${key}`)}"`),
    // ExecStart 里 $ 有特殊含义，路径里的 $ 要写成 $$。
    `ExecStart=${launcher.replaceAll('$', '$$')} start --foreground`,
    'KillMode=control-group',
    'Restart=on-failure',
    'RestartPreventExitStatus=3',
    'UMask=0077',
    'NoNewPrivileges=true',
    'PrivateTmp=true',
    `MemoryMax=${BASE_MEMORY_BYTES + runs * RUN_MEMORY_BYTES}`,
    `TasksMax=${BASE_TASKS + runs * RUN_TASKS}`,
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    '',
  ]
  return lines.join('\n')
}

/**
 * podman run 的参数（不含 `podman` 本身）。
 * @param {object} instance 注册表里的实例记录
 * @param {ReturnType<import('./layout.mjs').resolveControl>} control
 * @param {string} podmanImage
 * @returns {string[]}
 */
export function podmanRunArgs(instance, control, podmanImage) {
  const id = validateInstanceId(instance?.id)
  const target = control.instance(id)
  const port = portOf(instance)
  return [
    'run', '-d',
    '--name', containerName(id),
    '--userns=keep-id',
    '-p', `127.0.0.1:${port}:${CONTAINER_PORT}`,
    '-v', `${control.versionsDir}:/opt/tokenworks:ro`,
    '-v', `${target.dataHome}:/data`,
    '-v', `${target.stateHome}:/state`,
    '-v', `${target.configHome}:/config`,
    '-e', `TOKENWORKS_INSTANCE=${id}`,
    '-e', 'TOKENWORKS_PREFIX=/opt/tokenworks',
    '-e', 'XDG_DATA_HOME=/data',
    '-e', 'XDG_STATE_HOME=/state',
    '-e', 'XDG_CONFIG_HOME=/config',
    podmanImage,
  ]
}

/**
 * @param {object} options
 * @param {'process'|'systemd'|'podman'} options.backend
 * @param {ReturnType<import('./layout.mjs').resolveControl>} options.control
 * @param {(command: string, args: string[], options?: object) => {status: number|null, stdout?: string, stderr?: string, error?: Error}} [options.exec]
 * @param {string} [options.unitDirectory]
 * @param {string} [options.podmanImage]
 * @param {() => number} [options.now] 预留：后端只用命令结果定状态，不依赖时间
 */
export function createScheduler({
  backend,
  control,
  exec = spawnSync,
  unitDirectory = '/etc/systemd/system',
  podmanImage = 'localhost/tokenworks-runtime:latest',
  now = () => Date.now(),
} = {}) {
  if (!SCHEDULER_BACKENDS.includes(backend)) {
    throw failure('invalid-backend', `不支持的调度后端：${JSON.stringify(backend ?? null)}`, { details: { backend: typeof backend === 'string' ? backend : null } })
  }
  void now

  const idOf = instance => validateInstanceId(instance?.id)
  const envOfInstance = instance => instanceEnv(control, idOf(instance))

  function describe(instance) {
    const id = idOf(instance)
    if (backend === 'systemd') return { backend, name: unitName(id) }
    if (backend === 'podman') return { backend, name: containerName(id) }
    return { backend, name: launcherPath(control, id) }
  }

  function processStart(instance) {
    return outcome(exec(launcherPath(control, idOf(instance)), ['start'], { env: envOfInstance(instance) }))
  }

  function processStop(instance) {
    return outcome(exec(launcherPath(control, idOf(instance)), ['stop'], { env: envOfInstance(instance) }))
  }

  function processStatus(instance) {
    const result = exec(launcherPath(control, idOf(instance)), ['status', '--json'], { env: envOfInstance(instance) })
    if (result?.error !== undefined && result?.error !== null) return { state: 'unknown', detail: detailOf(result) }
    const text = typeof result?.stdout === 'string' ? result.stdout.trim() : ''
    let document = null
    try { document = JSON.parse(text) } catch { document = null }
    if (document !== null && typeof document === 'object' && typeof document.running === 'boolean') {
      return { state: document.running ? 'running' : 'stopped', detail: detailOf(result) }
    }
    return { state: 'unknown', detail: detailOf(result) || 'status 的输出不是 JSON' }
  }

  function systemdStart(instance) {
    const id = idOf(instance)
    const unit = unitName(id)
    try {
      mkdirSync(unitDirectory, { recursive: true })
      writeFileSync(path.join(unitDirectory, unit), unitFile(instance, control), { mode: 0o644 })
    } catch (error) {
      return { ok: false, detail: trimDetail(`写单元文件失败：${error?.message ?? error}`) }
    }
    const reloaded = outcome(exec('systemctl', ['daemon-reload']))
    if (!reloaded.ok) return reloaded
    return outcome(exec('systemctl', ['start', unit]))
  }

  function systemdStop(instance) {
    return outcome(exec('systemctl', ['stop', unitName(idOf(instance))]))
  }

  function systemdStatus(instance) {
    const result = exec('systemctl', ['is-active', unitName(idOf(instance))])
    if (result?.error !== undefined && result?.error !== null) return { state: 'unknown', detail: detailOf(result) }
    const text = typeof result?.stdout === 'string' ? result.stdout.trim() : ''
    if (text === 'active') return { state: 'running', detail: text }
    if (text === 'inactive' || text === 'failed') return { state: 'stopped', detail: text }
    return { state: 'unknown', detail: text.length > 0 ? trimDetail(text) : detailOf(result) }
  }

  function systemdDestroy(instance) {
    const unit = unitName(idOf(instance))
    const steps = [
      outcome(exec('systemctl', ['stop', unit])),
      outcome(exec('systemctl', ['disable', unit])),
    ]
    try { rmSync(path.join(unitDirectory, unit), { force: true }) } catch (error) {
      steps.push({ ok: false, detail: trimDetail(`删单元文件失败：${error?.message ?? error}`) })
    }
    steps.push(outcome(exec('systemctl', ['daemon-reload'])))
    const failed = steps.filter(step => !step.ok)
    return { ok: failed.length === 0, detail: failed.map(step => step.detail).filter(Boolean).join('；') }
  }

  function podmanStart(instance) {
    return outcome(exec('podman', podmanRunArgs(instance, control, podmanImage)))
  }

  function podmanStop(instance) {
    return outcome(exec('podman', ['stop', containerName(idOf(instance))]))
  }

  function podmanStatus(instance) {
    const result = exec('podman', ['inspect', '-f', '{{.State.Running}}', containerName(idOf(instance))])
    if (result?.error !== undefined && result?.error !== null) return { state: 'unknown', detail: detailOf(result) }
    const text = typeof result?.stdout === 'string' ? result.stdout.trim() : ''
    if (text === 'true') return { state: 'running', detail: text }
    if (text === 'false') return { state: 'stopped', detail: text }
    return { state: 'unknown', detail: text.length > 0 ? trimDetail(text) : detailOf(result) }
  }

  function podmanDestroy(instance) {
    return outcome(exec('podman', ['rm', '-f', containerName(idOf(instance))]))
  }

  if (backend === 'systemd') {
    return { name: backend, describe, start: systemdStart, stop: systemdStop, status: systemdStatus, destroy: systemdDestroy }
  }
  if (backend === 'podman') {
    return { name: backend, describe, start: podmanStart, stop: podmanStop, status: podmanStatus, destroy: podmanDestroy }
  }
  return {
    name: backend,
    describe,
    start: processStart,
    stop: processStop,
    status: processStatus,
    destroy: processStop,
  }
}
