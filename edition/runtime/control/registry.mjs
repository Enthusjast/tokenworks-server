// 实例注册表：控制面记住每个用户实例的状态、配额与端口（Phase 9 / D）。
//
// 不变量：
// 1. 每次改动都整份原子落盘（临时文件 + rename，0600）——控制面崩在写半截时，磁盘上要么是旧的完整文件，
//    要么是新的完整文件；
// 2. 状态只能按迁移表走：非法迁移抛 invalid-transition，不悄悄改状态；
// 3. 读不到文件 = 空注册表；读得到但内容不对 = registry-corrupt（宁可停摆也不把坏文件当成空表覆盖掉）；
// 4. 返回给调用方的都是副本——外部改返回值改不到注册表。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { failure } from '../cli/lib/errors.mjs'
import { CONTROL_SCHEMA_VERSION, validateInstanceId } from './layout.mjs'

/** 实例可能处于的状态。 */
export const INSTANCE_STATES = Object.freeze(['creating', 'stopped', 'starting', 'running', 'stopping', 'destroying', 'failed'])

/** 允许的迁移（另外：状态不变永远允许，任何状态都可以进 destroying）。 */
const TRANSITIONS = Object.freeze({
  creating: Object.freeze(['stopped', 'failed', 'destroying']),
  stopped: Object.freeze(['starting', 'stopping', 'destroying']),
  starting: Object.freeze(['running', 'failed', 'stopping']),
  running: Object.freeze(['stopping', 'failed']),
  stopping: Object.freeze(['stopped', 'failed']),
  destroying: Object.freeze([]),
  failed: Object.freeze(['starting', 'stopping', 'destroying']),
})

/** 配额缺省值：控制面没给就按这个来，调度器据此定 MemoryMax/TasksMax。 */
export const DEFAULT_QUOTA = Object.freeze({
  maxConcurrentRuns: 2,
  maxRunSeconds: 1800,
  maxWorkspaceBytes: 2 * 1024 * 1024 * 1024,
  maxArtifactsBytes: 512 * 1024 * 1024,
})

const corrupt = reason => failure('registry-corrupt', `实例注册表读不了：${reason}`)
const clone = value => JSON.parse(JSON.stringify(value))

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function stateOf(value) {
  if (typeof value !== 'string' || !INSTANCE_STATES.includes(value)) {
    throw failure('invalid-state', `实例状态不合法：${JSON.stringify(value ?? null)}`, { details: { state: typeof value === 'string' ? value : null } })
  }
  return value
}

function ownerOf(value) {
  if (!isPlainObject(value) || typeof value.subject !== 'string' || value.subject.length === 0) {
    throw failure('invalid-owner', '实例必须有 owner.subject（非空字符串）')
  }
  if (value.userName !== undefined && value.userName !== null && typeof value.userName !== 'string') {
    throw failure('invalid-owner', 'owner.userName 必须是字符串')
  }
  return { subject: value.subject, userName: typeof value.userName === 'string' ? value.userName : null }
}

function portOf(value) {
  if (value === undefined || value === null) return null
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw failure('invalid-instance', `端口不合法：${JSON.stringify(value ?? null)}`, { details: { port: value } })
  }
  return value
}

function countOf(value, name) {
  if (value === undefined || value === null) return DEFAULT_QUOTA[name]
  if (!Number.isSafeInteger(value) || value < 0) {
    throw failure('invalid-instance', `配额 ${name} 不合法：${JSON.stringify(value ?? null)}`, { details: { field: name } })
  }
  return value
}

function quotaOf(value) {
  if (value !== undefined && value !== null && !isPlainObject(value)) {
    throw failure('invalid-instance', '配额必须是对象', { details: { field: 'quota' } })
  }
  const source = isPlainObject(value) ? value : {}
  return {
    maxConcurrentRuns: countOf(source.maxConcurrentRuns, 'maxConcurrentRuns'),
    maxRunSeconds: countOf(source.maxRunSeconds, 'maxRunSeconds'),
    maxWorkspaceBytes: countOf(source.maxWorkspaceBytes, 'maxWorkspaceBytes'),
    maxArtifactsBytes: countOf(source.maxArtifactsBytes, 'maxArtifactsBytes'),
  }
}

function schedulerOf(value) {
  if (value !== undefined && value !== null && !isPlainObject(value)) {
    throw failure('invalid-instance', 'scheduler 必须是对象', { details: { field: 'scheduler' } })
  }
  const source = isPlainObject(value) ? value : {}
  if (source.backend !== undefined && source.backend !== null && (typeof source.backend !== 'string' || source.backend.length === 0)) {
    throw failure('invalid-instance', 'scheduler.backend 必须是非空字符串', { details: { field: 'scheduler.backend' } })
  }
  if (source.name !== undefined && source.name !== null && typeof source.name !== 'string') {
    throw failure('invalid-instance', 'scheduler.name 必须是字符串', { details: { field: 'scheduler.name' } })
  }
  return {
    backend: typeof source.backend === 'string' ? source.backend : 'process',
    name: typeof source.name === 'string' ? source.name : null,
  }
}

function textOrNull(value, field) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw failure('invalid-instance', `${field} 必须是字符串`, { details: { field } })
  return value
}

function timestampOf(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 磁盘上的记录 → 内存里的完整记录；缺字段按缺省补，字段类型不对就算文件坏了。 */
function normalize(raw) {
  if (!isPlainObject(raw)) throw corrupt('instances 里有不是对象的条目')
  let id
  try { id = validateInstanceId(raw.id) } catch { throw corrupt(`实例 id 不合法：${JSON.stringify(raw.id ?? null)}`) }
  let owner
  let quota
  let scheduler
  try {
    owner = ownerOf(raw.owner)
    quota = quotaOf(raw.quota)
    scheduler = schedulerOf(raw.scheduler)
    stateOf(raw.state)
  } catch { throw corrupt(`实例 ${id} 的字段不合法`) }
  return {
    id,
    owner,
    state: raw.state,
    createdAt: timestampOf(raw.createdAt, 0),
    updatedAt: timestampOf(raw.updatedAt, 0),
    lastActiveAt: timestampOf(raw.lastActiveAt, 0),
    version: textOrNull(raw.version, 'version'),
    previousVersion: textOrNull(raw.previousVersion, 'previousVersion'),
    port: portOf(raw.port),
    quota,
    scheduler,
    error: raw.error ?? null,
  }
}

/**
 * @param {ReturnType<import('./layout.mjs').resolveControl>} control
 * @param {{now?: () => number}} [options]
 */
export function createRegistry(control, { now = () => Date.now() } = {}) {
  const file = control.registryFile
  let sequence = 0

  function load() {
    let text
    try { text = readFileSync(file, 'utf8') } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
    let document
    try { document = JSON.parse(text) } catch { throw corrupt('不是合法的 JSON') }
    if (!isPlainObject(document) || document.schemaVersion !== CONTROL_SCHEMA_VERSION || !Array.isArray(document.instances)) {
      throw corrupt('格式不对（应为 {schemaVersion, instances}）')
    }
    const instances = document.instances.map(normalize)
    const seen = new Set()
    for (const instance of instances) {
      if (seen.has(instance.id)) throw corrupt(`实例 ${instance.id} 出现了两次`)
      seen.add(instance.id)
    }
    return instances
  }

  function save(instances) {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const temporary = `${file}.${process.pid}.${sequence++}.tmp`
    writeFileSync(temporary, `${JSON.stringify({ schemaVersion: CONTROL_SCHEMA_VERSION, instances }, null, 2)}\n`, { mode: 0o600 })
    renameSync(temporary, file)
  }

  function require(instances, id) {
    const instance = instances.find(entry => entry.id === id)
    if (instance === undefined) throw failure('no-such-instance', `没有这个实例：${id}`, { details: { id } })
    return instance
  }

  return {
    list() {
      return clone(load())
    },

    get(id) {
      return clone(require(load(), id))
    },

    findBySubject(subject) {
      const found = load().find(entry => entry.owner.subject === subject)
      return found === undefined ? null : clone(found)
    },

    create(input) {
      const source = isPlainObject(input) ? input : {}
      const id = validateInstanceId(source.id)
      const instances = load()
      if (instances.some(entry => entry.id === id)) {
        throw failure('instance-exists', `实例 ${id} 已经存在`, { details: { id } })
      }
      const at = now()
      const instance = {
        id,
        owner: ownerOf(source.owner),
        state: stateOf(source.state ?? 'creating'),
        createdAt: at,
        updatedAt: at,
        lastActiveAt: at,
        version: textOrNull(source.version, 'version'),
        previousVersion: textOrNull(source.previousVersion, 'previousVersion'),
        port: portOf(source.port),
        quota: quotaOf(source.quota),
        scheduler: schedulerOf(source.scheduler),
        error: source.error ?? null,
      }
      instances.push(instance)
      save(instances)
      return clone(instance)
    },

    update(id, patch) {
      const instances = load()
      const instance = require(instances, id)
      const source = isPlainObject(patch) ? patch : {}
      const next = { ...instance }
      if (source.state !== undefined) {
        const to = stateOf(source.state)
        if (to !== instance.state && to !== 'destroying' && !TRANSITIONS[instance.state].includes(to)) {
          throw failure('invalid-transition', `实例 ${id} 不能从 ${instance.state} 变成 ${to}`, { details: { id, from: instance.state, to } })
        }
        next.state = to
      }
      if (source.owner !== undefined) next.owner = ownerOf(source.owner)
      if (source.version !== undefined) next.version = textOrNull(source.version, 'version')
      if (source.previousVersion !== undefined) next.previousVersion = textOrNull(source.previousVersion, 'previousVersion')
      if (source.port !== undefined) next.port = portOf(source.port)
      if (source.quota !== undefined) next.quota = quotaOf(source.quota)
      if (source.scheduler !== undefined) next.scheduler = schedulerOf(source.scheduler)
      if (source.error !== undefined) next.error = source.error ?? null
      if (source.lastActiveAt !== undefined) next.lastActiveAt = timestampOf(source.lastActiveAt, instance.lastActiveAt)
      next.updatedAt = now()
      instances[instances.indexOf(instance)] = next
      save(instances)
      return clone(next)
    },

    remove(id) {
      const instances = load()
      const instance = require(instances, id)
      save(instances.filter(entry => entry.id !== instance.id))
      return clone(instance)
    },
  }
}
