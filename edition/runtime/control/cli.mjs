// tokenworks-control：控制面的运维命令行。除 serve 与 token show 外，所有子命令都通过控制面的 Unix 套接字
// 用管理员令牌调用 /control/v1；serve 在本进程里把真正的模块装起来并一直守着。
import { randomBytes } from 'node:crypto'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { createAudit } from '../cli/lib/api/audit.mjs'
import { EXIT, errorDocument, exitCodeOf, failure } from '../cli/lib/errors.mjs'
import { parseOptions, usageError } from '../cli/lib/options.mjs'
import { emitJson, err, out } from '../cli/lib/output.mjs'
import { ensurePrivateDir } from '../cli/lib/private-dir.mjs'
import { createTokenVerifier } from './auth.mjs'
import { createBackup } from './backup.mjs'
import { createIdle } from './idle.mjs'
import { createJobs } from './jobs.mjs'
import { resolveControl } from './layout.mjs'
import { createRegistry } from './registry.mjs'
import { createScheduler } from './scheduler.mjs'
import { createControlServer, createJobHandlers } from './server.mjs'
import { createVersions } from './versions.mjs'

const USAGE = `tokenworks-control — 词元工坊控制面（一个用户一个 Runtime 实例）

  serve [--root <目录>] [--listen <host:port>] [--tls-cert <文件> --tls-key <文件>]
  instances [--json]
  instance <id> [--json]
  start <id>
  stop <id>
  destroy <id> --yes
  jobs [--json]
  reclaim [--idle <秒>]
  backup <id>
  backups <id> [--json]
  restore <id> <file>
  update <id> [--version <版本>]
  versions [--json]
  token show

通用选项：--root <目录> 控制面根目录（默认取 $TOKENWORKS_CONTROL_ROOT，再默认 /var/lib/tokenworks-control）；
--token <令牌> 管理员令牌（默认取 $TOKENWORKS_CONTROL_TOKEN，再默认 <root>/admin.token）；
--json 输出控制面返回的 JSON 文档。
退出码：0 成功；1 失败；2 找不到（控制面没在运行、实例或令牌不存在）；3 状态冲突；14 需要确认。`

/** 空闲回收的巡检间隔：每 5 分钟扫一遍运行中的实例。 */
const IDLE_SWEEP_MS = 5 * 60_000
const DEFAULT_IDLE_SECONDS = 3600
/** control.json 缺省值：先按「进程」后端跑；auth 留空表示只有本机管理员令牌可用。 */
const DEFAULT_CONFIG = Object.freeze({
  scheduler: Object.freeze({ backend: 'process' }),
  auth: Object.freeze({ issuer: '', audience: '', jwksUrl: '' }),
  idleSeconds: DEFAULT_IDLE_SECONDS,
})
const COMMON = { booleans: ['json'], strings: ['root', 'token'] }
const SPEC = {
  serve: { booleans: ['json'], strings: ['root', 'listen', 'tls-cert', 'tls-key'] },
  instances: COMMON,
  instance: COMMON,
  start: COMMON,
  stop: COMMON,
  destroy: { booleans: ['json', 'yes'], strings: ['root', 'token'] },
  jobs: COMMON,
  reclaim: { booleans: ['json'], strings: ['root', 'token', 'idle'] },
  backup: COMMON,
  backups: COMMON,
  restore: COMMON,
  update: { booleans: ['json'], strings: ['root', 'token', 'version'] },
  versions: COMMON,
  token: COMMON,
}

const pad = (text, width) => String(text).padEnd(width)
const stamp = value => {
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString()
  return typeof value === 'string' && value.length > 0 ? value : '—'
}
const ownerOf = instance => instance?.owner?.userName ?? instance?.owner?.subject ?? '—'

function bytesText(value) {
  if (!Number.isFinite(value)) return '—'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1 }
  return `${Number.isInteger(size) ? size : size.toFixed(1)} ${units[unit]}`
}

function controlOf(options, env) {
  return resolveControl({ ...env, ...(options.root === undefined ? {} : { TOKENWORKS_CONTROL_ROOT: options.root }) })
}

/** 管理员令牌：--token、环境变量、根目录里的 admin.token，依次取；都没有就让操作者先去起控制面。 */
async function readAdminToken(control, options, env) {
  if (typeof options.token === 'string' && options.token.length > 0) return options.token
  if (typeof env.TOKENWORKS_CONTROL_TOKEN === 'string' && env.TOKENWORKS_CONTROL_TOKEN.length > 0) return env.TOKENWORKS_CONTROL_TOKEN
  let token = ''
  try { token = (await readFile(control.adminTokenFile, 'utf8')).trim() } catch { /* 文件不存在：走下面的提示 */ }
  if (token.length > 0) return token
  throw failure('no-admin-token', '找不到管理员令牌：先运行 tokenworks-control serve，或用 --token / TOKENWORKS_CONTROL_TOKEN 指定。', { exit: EXIT.notFound })
}

/** 经 Unix 套接字发一个 JSON 请求；套接字文件不在就是控制面没在运行。 */
function request(control, token, method, pathname, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8')
    const req = http.request({
      socketPath: control.socketPath,
      method,
      path: `/control/v1${pathname}`,
      headers: {
        authorization: `Bearer ${token}`,
        ...(payload === null ? {} : { 'content-type': 'application/json', 'content-length': String(payload.length) }),
      },
    }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let document = null
        try { document = JSON.parse(text) } catch { /* 不是 JSON：留给调用方按「控制面异常」处理 */ }
        resolve({ status: res.statusCode ?? 0, document })
      })
    })
    req.on('error', error => {
      if (error?.code === 'ENOENT' || error?.code === 'ECONNREFUSED') {
        reject(failure('control-not-running', `控制面没有在运行（${control.socketPath}）：先执行 tokenworks-control serve。`, { exit: EXIT.notFound }))
        return
      }
      reject(error)
    })
    if (payload !== null) req.write(payload)
    req.end()
  })
}

/** 调控制面并把错误文档翻成 failure：404 是「找不到」，409 是「状态冲突」，其余按一般失败。 */
async function call(options, env, method, pathname, body) {
  const control = controlOf(options, env)
  const token = await readAdminToken(control, options, env)
  const response = await request(control, token, method, pathname, body)
  const document = response.document
  if (document === null || typeof document !== 'object') {
    throw failure('invalid-response', `控制面返回的不是 JSON（HTTP ${response.status}）`)
  }
  if (document.ok !== true) {
    const error = document.error ?? {}
    const exit = response.status === 404 ? EXIT.notFound : response.status === 409 ? EXIT.conflict : EXIT.failed
    throw failure(typeof error.code === 'string' ? error.code : 'failed', error.message ?? '控制面拒绝了请求', { retryable: error.retryable === true, details: error.details, exit })
  }
  return document
}

function requireId(options) {
  const id = options.positional[0]
  if (typeof id !== 'string' || id.length === 0) throw usageError('需要实例编号')
  return id
}

/** 人类可读的输出；--json 时原样打印控制面的文档。 */
function report(options, document, print) {
  if (options.json === true) emitJson(document)
  else print(document)
}

function printInstances(instances) {
  if (instances.length === 0) { out('没有实例。'); return }
  out(`${pad('编号', 18)}${pad('状态', 11)}${pad('端口', 7)}${pad('版本', 12)}所有者`)
  for (const instance of instances) {
    out(`${pad(instance.id, 18)}${pad(instance.state, 11)}${pad(instance.port ?? '—', 7)}${pad(instance.version ?? '—', 12)}${ownerOf(instance)}`)
  }
}

function printInstance({ instance, status }) {
  const quota = instance.quota ?? {}
  out(`实例：${instance.id}`)
  out(`状态：${instance.state}${status === undefined || status === null ? '' : `（调度器：${status.state}）`}`)
  out(`所有者：${ownerOf(instance)}（${instance.owner?.subject ?? '—'}）`)
  out(`端口：${instance.port ?? '—'}`)
  out(`版本：${instance.version ?? '—'}（上一版：${instance.previousVersion ?? '—'}）`)
  out(`调度器：${instance.scheduler?.backend ?? '—'}（${instance.scheduler?.name ?? '—'}）`)
  out(`配额：并发 ${quota.maxConcurrentRuns ?? '—'}，单次 ${quota.maxRunSeconds ?? '—'} 秒，工作区 ${bytesText(quota.maxWorkspaceBytes)}，产物 ${bytesText(quota.maxArtifactsBytes)}`)
  out(`创建时间：${stamp(instance.createdAt)}；最后活动：${stamp(instance.lastActiveAt)}`)
  if (instance.error !== null && instance.error !== undefined) {
    out(`错误：${[instance.error.code, instance.error.message].filter(Boolean).join(' ')}`)
  }
}

function printJobs(jobs) {
  if (jobs.length === 0) { out('没有作业。'); return }
  out(`${pad('作业', 24)}${pad('类型', 20)}${pad('实例', 18)}${pad('状态', 11)}创建时间`)
  for (const job of jobs) {
    out(`${pad(job.id, 24)}${pad(job.kind, 20)}${pad(job.instanceId, 18)}${pad(job.state, 11)}${stamp(job.createdAt)}`)
  }
}

function printBackups(backups) {
  if (backups.length === 0) { out('没有备份。'); return }
  out(`${pad('文件', 48)}${pad('字节', 12)}${pad('sha256', 66)}创建时间`)
  for (const backup of backups) {
    out(`${pad(path.basename(backup.file), 48)}${pad(backup.bytes ?? '—', 12)}${pad(backup.sha256 ?? '—', 66)}${stamp(backup.createdAt)}`)
  }
}

function printVersions(versions) {
  if (versions.length === 0) { out('还没有导入任何版本。'); return }
  out(`${pad('版本', 16)}${pad('导入时间', 26)}sha256`)
  for (const version of versions) {
    out(`${pad(version.version, 16)}${pad(stamp(version.importedAt), 26)}${version.sha256 ?? '—'}`)
  }
}

async function instances(args, env) {
  const options = parseOptions(args, SPEC.instances)
  report(options, await call(options, env, 'GET', '/instances'), document => printInstances(document.instances))
}

async function instance(args, env) {
  const options = parseOptions(args, SPEC.instance)
  const id = requireId(options)
  report(options, await call(options, env, 'GET', `/instances/${encodeURIComponent(id)}`), printInstance)
}

async function start(args, env) {
  const options = parseOptions(args, SPEC.start)
  const id = requireId(options)
  const document = await call(options, env, 'POST', `/instances/${encodeURIComponent(id)}/start`)
  if (options.json === true) { emitJson(document); return document.instance.state === 'running' ? EXIT.ok : EXIT.failed }
  if (document.instance.state !== 'running') {
    err(`启动失败：${document.instance.error?.message ?? document.instance.state}`)
    return EXIT.failed
  }
  out(`已启动：${document.instance.id}`)
}

async function stop(args, env) {
  const options = parseOptions(args, SPEC.stop)
  const id = requireId(options)
  const document = await call(options, env, 'POST', `/instances/${encodeURIComponent(id)}/stop`)
  if (options.json === true) { emitJson(document); return document.instance.state === 'stopped' ? EXIT.ok : EXIT.failed }
  if (document.instance.state !== 'stopped') {
    err(`停止失败：${document.instance.error?.message ?? document.instance.state}`)
    return EXIT.failed
  }
  out(`已停止：${document.instance.id}`)
}

async function destroy(args, env) {
  const options = parseOptions(args, SPEC.destroy)
  const id = requireId(options)
  if (options.yes !== true) throw failure('needs-confirmation', '删除实例会连同它的数据一起清掉，不可恢复；确认请加 --yes。')
  const document = await call(options, env, 'DELETE', `/instances/${encodeURIComponent(id)}`, { confirm: id })
  report(options, document, ({ job }) => out(`已提交删除：${id}（作业 ${job.id}）`))
}

async function jobs(args, env) {
  const options = parseOptions(args, SPEC.jobs)
  report(options, await call(options, env, 'GET', '/jobs'), document => printJobs(document.jobs))
}

async function reclaim(args, env) {
  const options = parseOptions(args, SPEC.reclaim)
  const idleSeconds = options.idle === undefined ? DEFAULT_IDLE_SECONDS : Number(options.idle)
  if (!Number.isFinite(idleSeconds) || idleSeconds <= 0) throw usageError('--idle 必须是正数（秒）')
  report(options, await call(options, env, 'POST', '/reclaim', { idleSeconds }), document => {
    out(`检查了 ${document.checked} 个实例，回收了 ${document.stopped.length} 个${document.stopped.length === 0 ? '。' : `：${document.stopped.join('、')}`}`)
  })
}

async function backup(args, env) {
  const options = parseOptions(args, SPEC.backup)
  const id = requireId(options)
  const document = await call(options, env, 'POST', `/instances/${encodeURIComponent(id)}/backups`)
  report(options, document, ({ job }) => out(`已提交备份作业：${job.id}`))
}

async function backups(args, env) {
  const options = parseOptions(args, SPEC.backups)
  const id = requireId(options)
  report(options, await call(options, env, 'GET', `/instances/${encodeURIComponent(id)}/backups`), document => printBackups(document.backups))
}

async function restore(args, env) {
  const options = parseOptions(args, SPEC.restore)
  const id = requireId(options)
  const file = options.positional[1]
  if (typeof file !== 'string' || file.length === 0) throw usageError('需要备份文件名')
  const document = await call(options, env, 'POST', `/instances/${encodeURIComponent(id)}/restore`, { file })
  report(options, document, ({ job }) => out(`已提交恢复作业：${job.id}`))
}

async function update(args, env) {
  const options = parseOptions(args, SPEC.update)
  const id = requireId(options)
  const body = options.version === undefined ? {} : { version: options.version }
  const document = await call(options, env, 'POST', `/instances/${encodeURIComponent(id)}/update`, body)
  report(options, document, ({ job }) => out(`已提交更新作业：${job.id}（版本 ${job.input?.version ?? '—'}）`))
}

async function versions(args, env) {
  const options = parseOptions(args, SPEC.versions)
  report(options, await call(options, env, 'GET', '/versions'), document => printVersions(document.versions))
}

async function token(args, env) {
  const options = parseOptions(args, SPEC.token)
  if (options.positional[0] !== 'show') throw usageError('token 只支持 show')
  const value = await readAdminToken(controlOf(options, env), options, env)
  if (options.json === true) emitJson({ ok: true, token: value })
  else out(value)
}

function parseListen(value) {
  if (value === undefined) return null
  const cut = value.lastIndexOf(':')
  const host = cut <= 0 ? '' : value.slice(0, cut).replace(/^\[|\]$/g, '')
  const port = Number(value.slice(cut + 1))
  if (host.length === 0 || !Number.isInteger(port) || port < 0 || port > 65535) throw usageError('--listen 必须是 <host:port>，端口是 0–65535 的整数')
  return { host, port }
}

/** control.json 不存在就按缺省值建一份；存在但读不懂就报错，绝不覆盖操作者的配置。 */
async function loadConfig(control) {
  let text
  try {
    text = await readFile(control.configFile, 'utf8')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    await writeFile(control.configFile, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`, { mode: 0o600 })
    return DEFAULT_CONFIG
  }
  try {
    return JSON.parse(text)
  } catch {
    throw failure('invalid-config', `${control.configFile} 不是合法的 JSON`)
  }
}

/** 管理员令牌文件：没有就生成 32 字节随机十六进制；已有的顺手收紧到 0600。 */
async function ensureAdminToken(control) {
  let existing = ''
  try { existing = (await readFile(control.adminTokenFile, 'utf8')).trim() } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (existing.length > 0) {
    await chmod(control.adminTokenFile, 0o600)
    return existing
  }
  const token = randomBytes(32).toString('hex')
  await writeFile(control.adminTokenFile, `${token}\n`, { mode: 0o600 })
  return token
}

async function serve(args, env) {
  const options = parseOptions(args, SPEC.serve)
  const control = controlOf(options, env)
  const listen = parseListen(options.listen)
  let tls = null
  if (options['tls-cert'] !== undefined || options['tls-key'] !== undefined) {
    if (options['tls-cert'] === undefined || options['tls-key'] === undefined) throw usageError('--tls-cert 与 --tls-key 必须成对给出')
    tls = { cert: options['tls-cert'], key: options['tls-key'] }
  }
  const config = await loadConfig(control)
  for (const directory of [control.root, control.versionsDir, control.instancesDir, control.backupsDir]) {
    await ensurePrivateDir(directory)
  }
  const adminToken = await ensureAdminToken(control)
  const log = line => err(line)
  const audit = createAudit({ apiDir: control.root, apiAuditFile: control.auditFile })
  const registry = createRegistry(control)
  const scheduler = createScheduler({ backend: config.scheduler?.backend ?? DEFAULT_CONFIG.scheduler.backend, control })
  const backup = createBackup(control)
  // 传 registry：激活与回滚时由版本模块自己把 version / previousVersion 写回注册表。
  const versions = createVersions(control, {
    publisher: JSON.parse(await readFile(new URL('../../publisher/runtime-updates.json', import.meta.url), 'utf8')),
    registry,
  })
  const idle = createIdle(control, { registry, scheduler, audit })
  const jobs = createJobs(control, {
    handlers: createJobHandlers({ control, registry, scheduler, backup, versions, audit, log }),
    concurrency: Number.isInteger(config.jobs?.concurrency) && config.jobs.concurrency > 0 ? config.jobs.concurrency : 1,
  })
  // auth 没配齐就没有可验的 OIDC 令牌：控制面照常起，只有本机管理员令牌能用。
  const auth = config.auth ?? {}
  const verifier = typeof auth.issuer === 'string' && auth.issuer.length > 0
    && typeof auth.audience === 'string' && auth.audience.length > 0
    && typeof auth.jwksUrl === 'string' && auth.jwksUrl.length > 0
    ? createTokenVerifier({ issuer: auth.issuer, audience: auth.audience, jwksUrl: auth.jwksUrl })
    : null
  const idleSeconds = Number.isFinite(config.idleSeconds) && config.idleSeconds > 0 ? config.idleSeconds : DEFAULT_IDLE_SECONDS

  const server = await createControlServer({ control, registry, scheduler, jobs, backup, idle, versions, verifier, adminToken, audit, log, tls, listen })
  jobs.start()
  const sweep = setInterval(() => {
    idle.reclaim({ idleSeconds }).catch(error => log(`control: 空闲回收失败：${error?.message ?? error}`))
  }, IDLE_SWEEP_MS)
  out(`控制面已启动：${server.socketPath}`)
  if (server.address !== null) out(`HTTPS 监听：${server.address.host}:${server.address.port}`)
  if (verifier === null) out('未配置 OIDC（control.json 的 auth）：目前只有本机管理员令牌可用。')

  await new Promise(resolve => {
    process.once('SIGINT', resolve)
    process.once('SIGTERM', resolve)
  })
  clearInterval(sweep)
  await server.close()
  await jobs.stop()
  out('控制面已停止。')
}

const COMMANDS = { serve, instances, instance, start, stop, destroy, jobs, reclaim, backup, backups, restore, update, versions, token }

/**
 * @param {string[]} [argv] 不带 node 与脚本名的参数
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<number>} 退出码
 */
export async function main(argv = process.argv.slice(2), env = process.env) {
  const [command, ...rest] = argv
  if (command === undefined || command === 'help' || command === '--help' || command === '-h') {
    out(USAGE)
    return EXIT.ok
  }
  const json = rest.includes('--json')
  try {
    const handler = COMMANDS[command]
    if (handler === undefined) throw failure('unknown-command', `不认识的命令：${command}`)
    const code = await handler(rest, env)
    return Number.isInteger(code) ? code : EXIT.ok
  } catch (error) {
    if (json) {
      emitJson(errorDocument(error))
    } else {
      err(`tokenworks-control: ${error?.message ?? error}`)
      if (error?.code === 'usage' || error?.code === 'unknown-command') err(USAGE)
    }
    return exitCodeOf(error)
  }
}
