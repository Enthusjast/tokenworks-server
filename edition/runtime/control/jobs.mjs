// 任务队列（Phase 9 / D）：建实例、销毁、备份、恢复、更新都做成排队任务，控制面重启后状态还在。
//
// 不变量：
// 1. 每个状态变化都整份原子落盘（0600）——重启后知道哪些任务没跑完；
// 2. 重启时还在 running 的任务一律记成 failed(control-restarted)：控制面不知道它跑到哪了，
//    假装它还在跑会让调用方一直等；
// 3. 同时最多跑 concurrency 个任务；
// 4. 处理器抛错不带走循环——错误落到任务上（error.code ?? 'failed'），队列继续。
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { failure } from '../cli/lib/errors.mjs'
import { CONTROL_SCHEMA_VERSION } from './layout.mjs'

/** 落盘时只留最新的这么多个任务。 */
const MAX_PERSISTED_JOBS = 500

const JOB_STATES = new Set(['queued', 'running', 'succeeded', 'failed'])

const corrupt = reason => failure('jobs-corrupt', `任务表读不了：${reason}`)
const clone = value => JSON.parse(JSON.stringify(value))

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeJob(raw) {
  if (!isPlainObject(raw)) throw corrupt('jobs 里有不是对象的条目')
  if (typeof raw.id !== 'string' || raw.id.length === 0) throw corrupt('任务没有 id')
  if (typeof raw.kind !== 'string' || raw.kind.length === 0) throw corrupt(`任务 ${raw.id} 没有 kind`)
  if (typeof raw.instanceId !== 'string' && raw.instanceId !== null && raw.instanceId !== undefined) {
    throw corrupt(`任务 ${raw.id} 的 instanceId 不合法`)
  }
  if (!JOB_STATES.has(raw.state)) throw corrupt(`任务 ${raw.id} 的状态不合法：${JSON.stringify(raw.state ?? null)}`)
  return {
    id: raw.id,
    kind: raw.kind,
    instanceId: typeof raw.instanceId === 'string' ? raw.instanceId : null,
    input: isPlainObject(raw.input) ? raw.input : {},
    state: raw.state,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
    startedAt: typeof raw.startedAt === 'number' ? raw.startedAt : null,
    finishedAt: typeof raw.finishedAt === 'number' ? raw.finishedAt : null,
    result: raw.result ?? null,
    error: isPlainObject(raw.error) ? { code: String(raw.error.code ?? 'failed'), message: String(raw.error.message ?? '') } : null,
  }
}

/**
 * @param {ReturnType<import('./layout.mjs').resolveControl>} control
 * @param {object} options
 * @param {Record<string, (job: object) => Promise<unknown>|unknown>} options.handlers 任务种类 → 处理器
 * @param {() => number} [options.now]
 * @param {number} [options.concurrency]
 * @param {boolean} [options.persist]
 */
export function createJobs(control, { handlers = {}, now = () => Date.now(), concurrency = 1, persist = true } = {}) {
  const file = control.jobsFile
  let sequence = 0

  function load() {
    let text
    try { text = readFileSync(file, 'utf8') } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
    let document
    try { document = JSON.parse(text) } catch { throw corrupt('不是合法的 JSON') }
    if (!isPlainObject(document) || document.schemaVersion !== CONTROL_SCHEMA_VERSION || !Array.isArray(document.jobs)) {
      throw corrupt('格式不对（应为 {schemaVersion, jobs}）')
    }
    return document.jobs.map(normalizeJob)
  }

  function save() {
    if (!persist) return
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const kept = jobs.length > MAX_PERSISTED_JOBS ? jobs.slice(jobs.length - MAX_PERSISTED_JOBS) : jobs
    const temporary = `${file}.${process.pid}.${sequence++}.tmp`
    writeFileSync(temporary, `${JSON.stringify({ schemaVersion: CONTROL_SCHEMA_VERSION, jobs: kept }, null, 2)}\n`, { mode: 0o600 })
    renameSync(temporary, file)
  }

  let jobs = persist ? load() : []
  let started = false
  let active = 0
  let idleWaiters = []

  function settle() {
    if (active > 0) return
    const waiters = idleWaiters
    idleWaiters = []
    for (const resolve of waiters) resolve()
  }

  function pump() {
    if (!started) return
    while (active < concurrency) {
      const job = jobs.find(entry => entry.state === 'queued')
      if (job === undefined) break
      active += 1
      job.state = 'running'
      job.startedAt = now()
      save()
      void run(job).finally(() => {
        active -= 1
        pump()
        settle()
      })
    }
  }

  async function run(job) {
    try {
      // 用 hasOwn：handlers['constructor']、handlers['toString'] 不能落到 Object.prototype 上。
      const handler = Object.hasOwn(handlers, job.kind) ? handlers[job.kind] : undefined
      if (typeof handler !== 'function') throw failure('unknown-job-kind', `没有这个任务种类：${job.kind}`)
      const result = await handler(clone(job))
      job.result = result === undefined ? null : result
      job.state = 'succeeded'
    } catch (error) {
      job.state = 'failed'
      job.error = {
        code: typeof error?.code === 'string' ? error.code : 'failed',
        message: error?.message ?? String(error),
      }
    } finally {
      job.finishedAt = now()
      // 落盘失败不能把后台循环带崩：内存里的状态仍然是准的。
      try { save() } catch { /* 留给下一次状态变化再试 */ }
    }
  }

  return {
    enqueue(kind, instanceId, input = {}) {
      if (typeof kind !== 'string' || kind.length === 0) {
        throw failure('invalid-job-kind', `任务种类不合法：${JSON.stringify(kind ?? null)}`)
      }
      const job = {
        id: randomUUID(),
        kind,
        instanceId: typeof instanceId === 'string' ? instanceId : null,
        input: clone(isPlainObject(input) ? input : {}),
        state: 'queued',
        createdAt: now(),
        startedAt: null,
        finishedAt: null,
        result: null,
        error: null,
      }
      jobs.push(job)
      save()
      pump()
      return clone(job)
    },

    get(id) {
      const job = jobs.find(entry => entry.id === id)
      return job === undefined ? null : clone(job)
    },

    list({ instanceId, state } = {}) {
      return clone(jobs.filter(job => (instanceId === undefined || job.instanceId === instanceId)
        && (state === undefined || job.state === state)))
    },

    start() {
      if (started) return
      started = true
      let changed = false
      for (const job of jobs) {
        if (job.state !== 'running') continue
        job.state = 'failed'
        job.error = { code: 'control-restarted', message: '控制面重启时这个任务还在运行' }
        job.finishedAt = now()
        changed = true
      }
      if (changed) save()
      pump()
    },

    stop() {
      started = false
      return new Promise(resolve => {
        if (active === 0) resolve()
        else idleWaiters.push(resolve)
      })
    },
  }
}
