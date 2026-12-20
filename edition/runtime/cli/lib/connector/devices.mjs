// Connector 设备库（`layout.connectorDevicesFile` = <stateHome>/connector-devices.json，0600）。
//
// 只存公钥与元数据：私钥永远在桌面端，Runtime 这边没有能冒充设备的东西。
// 不变量：
// 1. 写盘是「临时文件 + rename」的原子写，目录 0700；
// 2. 每次改动都是「读 → 改 → 写」一气呵成的同步代码，进程内的并发调用插不进来；
// 3. 文件坏了直接报 device-store-corrupt：宁可停下，也不猜、更不覆盖。
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { failure } from '../errors.mjs'

const SCHEMA_VERSION = 1
/** 连续这么多次登记失败（超时或主人拒绝）就封一段时间。 */
const ENROLL_FAILURE_LIMIT = 3
const ENROLL_BLOCK_MS = 60 * 60 * 1000

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const corrupt = message => failure('device-store-corrupt', message)
const copy = device => ({ ...device, capabilities: [...device.capabilities] })

const emptyState = () => ({ schemaVersion: SCHEMA_VERSION, devices: [], enrollFailures: 0, enrollBlockedUntil: null })

/** ensurePrivateDir 的同步版：这个库整体是同步的（enroll 是同步的），不能等 Promise。 */
function privateDirSync(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  try { chmodSync(directory, 0o700) } catch (error) { if (error?.code !== 'ENOENT') throw error }
}

function parseDevice(entry) {
  if (!isPlainObject(entry)) throw corrupt('设备记录不是对象')
  if (typeof entry.deviceId !== 'string' || entry.deviceId.length === 0) throw corrupt('设备记录缺 deviceId')
  if (typeof entry.key !== 'string' || entry.key.length === 0) throw corrupt('设备记录缺 key')
  for (const field of ['name', 'platform', 'appVersion']) {
    if (typeof entry[field] !== 'string') throw corrupt(`设备记录的 ${field} 不是字符串`)
  }
  if (!Array.isArray(entry.capabilities) || entry.capabilities.some(capability => typeof capability !== 'string')) {
    throw corrupt('设备记录的 capabilities 不是字符串数组')
  }
  if (!Number.isFinite(entry.trustedAt)) throw corrupt('设备记录缺 trustedAt')
  for (const field of ['lastConnectedAt', 'revokedAt']) {
    if (entry[field] !== null && !Number.isFinite(entry[field])) throw corrupt(`设备记录的 ${field} 不对`)
  }
  return {
    deviceId: entry.deviceId,
    key: entry.key,
    name: entry.name,
    platform: entry.platform,
    appVersion: entry.appVersion,
    capabilities: [...entry.capabilities],
    trustedAt: entry.trustedAt,
    lastConnectedAt: entry.lastConnectedAt,
    revokedAt: entry.revokedAt,
  }
}

/** 读整份库；文件不存在就是空的，其余读不出来一律算坏。 */
function readState(file) {
  let text
  try { text = readFileSync(file, 'utf8') }
  catch (error) {
    if (error?.code === 'ENOENT') return emptyState()
    throw corrupt(`读不出设备库：${error.message}`)
  }
  let raw
  try { raw = JSON.parse(text) } catch { throw corrupt('设备库不是合法 JSON') }
  if (!isPlainObject(raw) || raw.schemaVersion !== SCHEMA_VERSION || !Array.isArray(raw.devices)) {
    throw corrupt('设备库的 schema 不对')
  }
  const devices = raw.devices.map(parseDevice)
  const seen = new Set()
  for (const device of devices) {
    if (seen.has(device.deviceId)) throw corrupt('设备库里有重复的 deviceId')
    seen.add(device.deviceId)
  }
  const enrollFailures = Number.isInteger(raw.enrollFailures) && raw.enrollFailures >= 0 ? raw.enrollFailures : 0
  const enrollBlockedUntil = Number.isFinite(raw.enrollBlockedUntil) ? raw.enrollBlockedUntil : null
  return { schemaVersion: SCHEMA_VERSION, devices, enrollFailures, enrollBlockedUntil }
}

function writeState(file, state) {
  privateDirSync(path.dirname(file))
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    renameSync(temporary, file)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
  chmodSync(file, 0o600)
}

/** 进程内串行的读-改-写：mutate 抛错就什么都不落盘。 */
function commit(file, mutate) {
  const state = readState(file)
  const result = mutate(state)
  writeState(file, state)
  return result
}

function requireDevice(device) {
  if (!isPlainObject(device)) throw new TypeError('device 必须是对象')
  for (const field of ['deviceId', 'key', 'name', 'platform', 'appVersion']) {
    if (typeof device[field] !== 'string') throw new TypeError(`device.${field} 必须是字符串`)
  }
  if (!Array.isArray(device.capabilities) || device.capabilities.some(capability => typeof capability !== 'string')) {
    throw new TypeError('device.capabilities 必须是字符串数组')
  }
  return device
}

/**
 * @param {{connectorDevicesFile: string}} layout
 * @param {{maxDevices?: number, now?: () => number}} [options]
 */
export function createDeviceStore(layout, { maxDevices = 5, now = () => Date.now() } = {}) {
  const file = layout?.connectorDevicesFile
  if (typeof file !== 'string' || file.length === 0) throw new TypeError('layout.connectorDevicesFile 必须是路径')

  const find = (state, deviceId) => state.devices.find(device => device.deviceId === deviceId)
  const active = state => state.devices.filter(device => device.revokedAt === null)
  const noSuchDevice = deviceId => failure('no-such-device', `没有这台设备：${deviceId}`, { details: { deviceId } })

  return {
    /** 全部设备（含已吊销的），按登记时间从早到晚。 */
    list() {
      return [...readState(file).devices].sort((left, right) => left.trustedAt - right.trustedAt).map(copy)
    },

    get(deviceId) {
      const device = find(readState(file), deviceId)
      return device === undefined ? null : copy(device)
    },

    /** 登记一台新设备；名额按未吊销的设备算，吊销掉的设备不占坑。 */
    add(device) {
      requireDevice(device)
      return commit(file, state => {
        if (find(state, device.deviceId) !== undefined) {
          throw failure('device-exists', '这台设备已经登记过', { details: { deviceId: device.deviceId } })
        }
        if (active(state).length >= maxDevices) {
          throw failure('device-limit', `最多登记 ${maxDevices} 台设备`, { details: { maxDevices } })
        }
        const record = {
          deviceId: device.deviceId,
          key: device.key,
          name: device.name,
          platform: device.platform,
          appVersion: device.appVersion,
          capabilities: [...device.capabilities],
          trustedAt: now(),
          lastConnectedAt: null,
          revokedAt: null,
        }
        state.devices.push(record)
        return copy(record)
      })
    },

    /** 记一次连上；没这台设备就报 no-such-device。 */
    touch(deviceId, at = now()) {
      return commit(file, state => {
        const device = find(state, deviceId)
        if (device === undefined) throw noSuchDevice(deviceId)
        device.lastConnectedAt = at
        return copy(device)
      })
    },

    /** 整体替换授权（调用方先过滤成服务端允许的集合）。 */
    grant(deviceId, capabilities) {
      const list = Array.isArray(capabilities) ? capabilities.filter(capability => typeof capability === 'string') : []
      return commit(file, state => {
        const device = find(state, deviceId)
        if (device === undefined) throw noSuchDevice(deviceId)
        device.capabilities = [...new Set(list)]
        return copy(device)
      })
    },

    /** 吊销；重复吊销保留第一次的时间。 */
    revoke(deviceId, at = now()) {
      return commit(file, state => {
        const device = find(state, deviceId)
        if (device === undefined) throw noSuchDevice(deviceId)
        if (device.revokedAt === null) device.revokedAt = at
        return copy(device)
      })
    },

    enrollBlocked() {
      const until = readState(file).enrollBlockedUntil
      return until !== null && until > now()
    },

    /** 封禁到什么时候（毫秒时间戳）；没封就是 null。 */
    enrollBlockedUntil() {
      return readState(file).enrollBlockedUntil
    },

    /** 记一次登记失败；连续 ENROLL_FAILURE_LIMIT 次就封 ENROLL_BLOCK_MS。封禁过期后重新从 0 数。 */
    recordEnrollFailure() {
      return commit(file, state => {
        const at = now()
        if (state.enrollBlockedUntil !== null && state.enrollBlockedUntil <= at) {
          state.enrollFailures = 0
          state.enrollBlockedUntil = null
        }
        state.enrollFailures += 1
        if (state.enrollFailures >= ENROLL_FAILURE_LIMIT) state.enrollBlockedUntil = at + ENROLL_BLOCK_MS
        return { failures: state.enrollFailures, blockedUntil: state.enrollBlockedUntil }
      })
    },

    clearEnrollBlock() {
      return commit(file, state => {
        state.enrollFailures = 0
        state.enrollBlockedUntil = null
        return true
      })
    },
  }
}
