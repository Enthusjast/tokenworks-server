// run 记录与事件存储（/runtime/v1 的数据面）。
//
// 记录：`layout.apiRunsDir/<id>.json`，0600，临时文件 + rename 原子写。
// 事件：`layout.apiRunsDir/<id>.events.jsonl`，一行一个 JSON，seq 从 1 起逐个加一。
// 同一个 run 的写操作在进程内串行：seq 分配与记录更新不会互相穿插。
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { chmod, open, readFile, readdir, rename } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { failure } from '../errors.mjs'
import { ensurePrivateDir } from '../private-dir.mjs'

export const RUN_STATUSES = Object.freeze(['queued', 'running', 'waiting-approval', 'waiting-input', 'succeeded', 'failed', 'cancelled'])
export const TERMINAL_STATUSES = Object.freeze(['succeeded', 'failed', 'cancelled'])
/** 单个 run 的事件文件上限：超了就不再追加（appendEvent 返回 null）。 */
export const MAX_EVENTS_BYTES = 32 * 1024 * 1024

const RUN_SCHEMA_VERSION = 1
const RUN_ID_PATTERN = /^run_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const RUN_FILE_PATTERN = /^run_[0-9a-f-]{36}\.json$/
const TAIL_CHUNK = 8 * 1024

export function newRunId() {
  return `run_${randomUUID()}`
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const keys = Object.keys(value).filter(key => value[key] !== undefined).sort()
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
}

/** 同一份请求（工作区、预设、权限模式、模型、输入）永远得到同一个哈希。 */
export function requestHash({ workspace, preset, permissionMode, model, input } = {}) {
  let canonical
  try {
    canonical = canonicalJson({
      workspace: workspace ?? null,
      preset: preset ?? null,
      permissionMode: permissionMode ?? null,
      model: model ?? null,
      input: input ?? null,
    })
  } catch { throw failure('invalid-request', '请求内容无法规范化') }
  return createHash('sha256').update(canonical).digest('hex')
}

const runFile = (layout, id) => path.join(layout.apiRunsDir, `${id}.json`)
const eventsFile = (layout, id) => path.join(layout.apiRunsDir, `${id}.events.jsonl`)

/** 每个 run 一条写队列。 */
const runQueues = new Map()

function withRunLock(runId, task) {
  const previous = runQueues.get(runId) ?? Promise.resolve()
  const run = previous.then(task)
  const settled = run.then(() => {}, () => {})
  runQueues.set(runId, settled)
  settled.then(() => { if (runQueues.get(runId) === settled) runQueues.delete(runId) })
  return run
}

async function writeJsonAtomic(file, value) {
  await ensurePrivateDir(path.dirname(file))
  const temporary = `${file}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`)
    await handle.sync()
  } finally { await handle.close() }
  await rename(temporary, file)
  await chmod(file, 0o600)
}

async function readRunFile(layout, id) {
  try {
    const parsed = JSON.parse(await readFile(runFile(layout, id), 'utf8'))
    return parsed?.id === id ? parsed : null
  } catch { return null }
}

function modelOfRecord(model) {
  if (model === null || typeof model !== 'object') return null
  const provider = typeof model.provider === 'string' ? model.provider : null
  const name = typeof model.model === 'string' ? model.model : null
  if (provider === null || name === null) return null
  return typeof model.reasoningEffort === 'string'
    ? { provider, model: name, reasoningEffort: model.reasoningEffort }
    : { provider, model: name }
}

/**
 * 落一条新 run 记录。init 里缺的字段按契约补默认值。
 * @returns {Promise<object>} 落盘的记录
 */
export async function createRun(layout, init) {
  if (init === null || typeof init !== 'object' || Array.isArray(init)) throw failure('invalid-run', 'run 初始化必须是对象')
  if (typeof init.id !== 'string' || !RUN_ID_PATTERN.test(init.id)) throw failure('invalid-run-id', `run id 不合法：${init.id}`)
  const status = init.status ?? 'queued'
  if (!RUN_STATUSES.includes(status)) throw failure('invalid-run-status', `未知状态：${status}`)
  const now = new Date().toISOString()
  const run = {
    schemaVersion: RUN_SCHEMA_VERSION,
    id: init.id,
    idempotencyKey: typeof init.idempotencyKey === 'string' && init.idempotencyKey.length > 0 ? init.idempotencyKey : null,
    requestHash: typeof init.requestHash === 'string' ? init.requestHash : null,
    status,
    workspace: typeof init.workspace === 'string' ? init.workspace : '',
    preset: typeof init.preset === 'string' ? init.preset : null,
    permissionMode: typeof init.permissionMode === 'string' ? init.permissionMode : null,
    model: modelOfRecord(init.model),
    input: { text: typeof init.input?.text === 'string' ? init.input.text : '' },
    sessionId: typeof init.sessionId === 'string' ? init.sessionId : null,
    createdAt: typeof init.createdAt === 'string' ? init.createdAt : now,
    startedAt: typeof init.startedAt === 'string' ? init.startedAt : null,
    updatedAt: typeof init.updatedAt === 'string' ? init.updatedAt : now,
    finishedAt: typeof init.finishedAt === 'string' ? init.finishedAt : null,
    result: init.result ?? null,
    error: init.error ?? null,
    usage: init.usage ?? null,
    artifacts: Array.isArray(init.artifacts) ? init.artifacts : [],
    artifactsTruncated: init.artifactsTruncated === true,
    cancelRequested: init.cancelRequested === true,
    createdBy: init.createdBy ?? null,
  }
  await withRunLock(run.id, async () => {
    if (existsSync(runFile(layout, run.id))) throw failure('run-conflict', `run 已存在：${run.id}`)
    await writeJsonAtomic(runFile(layout, run.id), run)
  })
  return run
}

/** 读一条 run；id 不合法（含路径穿越）或文件不可读都返回 null，不抛错。 */
export async function readRun(layout, id) {
  if (typeof id !== 'string' || !RUN_ID_PATTERN.test(id)) return null
  return readRunFile(layout, id)
}

/**
 * 浅合并更新。终态 run 的状态不会被改回去，除非 patch 里显式给了 status。
 * @returns {Promise<object>} 更新后的记录
 */
export async function updateRun(layout, id, patch) {
  if (typeof id !== 'string' || !RUN_ID_PATTERN.test(id)) throw failure('no-such-run', `没有这个 run：${id}`)
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw failure('invalid-run', 'patch 必须是对象')
  return withRunLock(id, async () => {
    const current = await readRunFile(layout, id)
    if (current === null) throw failure('no-such-run', `没有这个 run：${id}`)
    const next = { ...current, ...patch, id: current.id, schemaVersion: RUN_SCHEMA_VERSION }
    // 终态是吸收态：收尾的写（补 artifacts、补 usage）不能把已经结束的状态改回运行中。
    if (TERMINAL_STATUSES.includes(current.status) && patch.status === undefined) next.status = current.status
    if (next.status !== undefined && !RUN_STATUSES.includes(next.status)) throw failure('invalid-run-status', `未知状态：${next.status}`)
    next.updatedAt = new Date().toISOString()
    await writeJsonAtomic(runFile(layout, id), next)
    return next
  })
}

async function allRuns(layout) {
  let names
  try { names = await readdir(layout.apiRunsDir) } catch { return [] }
  const runs = []
  for (const name of names) {
    if (!RUN_FILE_PATTERN.test(name)) continue
    const id = name.slice(0, -'.json'.length)
    if (!RUN_ID_PATTERN.test(id)) continue
    const run = await readRunFile(layout, id)
    if (run !== null) runs.push(run)
  }
  // 新的在前；createdAt 相同就按 id 排，保证分页稳定。
  runs.sort((left, right) => {
    if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? 1 : -1
    return left.id < right.id ? 1 : left.id > right.id ? -1 : 0
  })
  return runs
}

/**
 * 列 run，新的在前。`after` 是上一页最后一条的 id：找不到它就返回空表（分页到此为止）。
 */
export async function listRuns(layout, { status, limit = 20, after } = {}) {
  const runs = await allRuns(layout)
  const filtered = status === undefined || status === null ? runs : runs.filter(run => run.status === status)
  const max = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 1000) : 20
  let start = 0
  if (typeof after === 'string' && after.length > 0) {
    const index = filtered.findIndex(run => run.id === after)
    if (index < 0) return []
    start = index + 1
  }
  return filtered.slice(start, start + max)
}

/** 按幂等键找最近的一条 run。 */
export async function findByIdempotencyKey(layout, key) {
  if (typeof key !== 'string' || key.length === 0) return null
  const runs = await allRuns(layout)
  return runs.find(run => run.idempotencyKey === key) ?? null
}

/** 从文本里找最后一条带整数 seq 的完整行；partialFirst 表示第一行可能被截断。 */
function lastSeqIn(text, partialFirst) {
  const lines = text.split('\n')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (partialFirst && index === 0) break
    const line = lines[index].trim()
    if (line.length === 0) continue
    try {
      const parsed = JSON.parse(line)
      if (Number.isInteger(parsed?.seq)) return parsed.seq
    } catch { /* 半行或坏行：往前找。 */ }
  }
  return null
}

/** 只读事件文件的尾巴，拿回 {seq, size}；文件不存在就是 {0, 0}。 */
async function eventsTail(file) {
  let handle
  try { handle = await open(file, 'r') }
  catch (error) {
    if (error?.code === 'ENOENT') return { seq: 0, size: 0 }
    throw error
  }
  try {
    const { size } = await handle.stat()
    if (size === 0) return { seq: 0, size: 0 }
    let chunk = TAIL_CHUNK
    for (;;) {
      const start = Math.max(0, size - chunk)
      const buffer = Buffer.alloc(size - start)
      await handle.read(buffer, 0, buffer.length, start)
      const seq = lastSeqIn(buffer.toString('utf8'), start > 0)
      if (seq !== null || start === 0) return { seq: seq ?? 0, size }
      chunk *= 4
    }
  } finally { await handle.close() }
}

/**
 * 追加一条事件，seq 在这个 run 内从 1 起连续。
 * @param {{maxEventsBytes?: number}} [options] 测试用：调小事件文件上限
 * @returns {Promise<object|null>} 写满了（超上限）就返回 null，什么都不写
 */
export async function appendEvent(layout, runId, { type, data } = {}, { maxEventsBytes = MAX_EVENTS_BYTES } = {}) {
  if (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId)) throw failure('invalid-run-id', `run id 不合法：${runId}`)
  if (typeof type !== 'string' || type.length === 0) throw failure('invalid-event', '事件类型必须是非空字符串')
  return withRunLock(runId, async () => {
    const file = eventsFile(layout, runId)
    const tail = await eventsTail(file)
    const event = { seq: tail.seq + 1, at: new Date().toISOString(), runId, type, data: data === undefined ? null : data }
    let line
    try { line = JSON.stringify(event) } catch { throw failure('invalid-event', '事件内容无法序列化') }
    const bytes = Buffer.byteLength(line, 'utf8') + 1
    if (tail.size + bytes > maxEventsBytes) return null
    await ensurePrivateDir(layout.apiRunsDir)
    const handle = await open(file, 'a', 0o600)
    try { await handle.writeFile(`${line}\n`) } finally { await handle.close() }
    await chmod(file, 0o600).catch(() => {})
    return event
  })
}

/** 读 seq > since 的事件，按 seq 升序，最多 limit 条。id 不合法返回空表。 */
export async function readEvents(layout, runId, { since = 0, limit = 1000 } = {}) {
  if (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId)) return []
  const file = eventsFile(layout, runId)
  if (!existsSync(file)) return []
  const max = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 10_000) : 1000
  const from = Number.isInteger(since) && since > 0 ? since : 0
  const events = []
  const stream = createReadStream(file, { encoding: 'utf8' })
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      const trimmed = line.trim()
      if (trimmed.length === 0) continue
      let parsed
      try { parsed = JSON.parse(trimmed) } catch { continue }
      if (!Number.isInteger(parsed?.seq) || parsed.seq <= from) continue
      events.push(parsed)
      if (events.length >= max) break
    }
  } finally {
    lines.close()
    stream.destroy()
  }
  events.sort((left, right) => left.seq - right.seq)
  return events
}

/**
 * 监督进程重启后调用：所有没结束的 run 记成失败（原因 host-restarted）。
 * @returns {Promise<number>} 被改写的 run 数
 */
export async function markInterrupted(layout, now = Date.now()) {
  const runs = await allRuns(layout)
  const stamp = new Date(now).toISOString()
  let changed = 0
  for (const run of runs) {
    if (TERMINAL_STATUSES.includes(run.status)) continue
    await updateRun(layout, run.id, {
      status: 'failed',
      error: { code: 'host-restarted', message: '监督进程重启，run 被打断' },
      finishedAt: stamp,
    })
    changed += 1
  }
  return changed
}
