// connector status|pending|confirm|cancel|devices|revoke|grant：桌面端接入（tokenworks-connector/1）的运维出口。
// 命令不直接碰设备库：全部走本机 Unix 套接字上的 admin 帧，Runtime 没在跑就没有连接器可问。
// 这里只打印设备号、能力这类公开信息；令牌、能力参数与结果、凭据包一律不进输出。
import { existsSync } from 'node:fs'
import net from 'node:net'
import { CAPABILITIES, DEFAULT_LIMITS, createFrameDecoder, encodeFrame } from '../connector-protocol.mjs'
import { readConfig } from '../config.mjs'
import { EXIT, failure } from '../errors.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, out } from '../output.mjs'
import { resolve } from '../paths.mjs'

const USAGE = `用法：
  tokenworks connector status [--json]                     连接器是否在跑、已连接设备与待确认接入
  tokenworks connector pending [--json]                    列出等待确认的接入（带序号与配对码）
  tokenworks connector confirm <序号> [--allow a,b] [--json]  确认一次接入（不给 --allow 就按设备申请的能力）
  tokenworks connector cancel <序号> [--json]              拒绝一次接入
  tokenworks connector devices [--json]                    列出登记过的设备
  tokenworks connector revoke <deviceId> [--json]          吊销一台设备
  tokenworks connector grant <deviceId> <a,b> [--json]     改一台设备被授予的能力`

/** 管理帧的请求号：一条连接只发一问，答复按这个号认。 */
const ADMIN_ID = 1
/** 监督进程不在或者连接器卡住时不能让人干等：5 秒不回就算超时。 */
const ADMIN_TIMEOUT_MS = 5_000
const NOT_RUNNING = 'Runtime 没有在运行（找不到连接器套接字）'

/** 解析选项；通用解析器抛的是 usageError，这里统一成命令的 failure。 */
function parse(args, spec) {
  try { return parseMachineOptions(args, spec) } catch (error) { throw failure('usage', error?.message ?? String(error)) }
}

/** 序号：pending 列表里从 1 开始的整数。 */
function pendingIndex(value) {
  const index = Number(value)
  if (!Number.isInteger(index) || index < 1) throw failure('usage', '序号必须是正整数（用 tokenworks connector pending 看序号）')
  return index
}

/** 能力列表：`a,b`；不认的能力在这里就拦下，别让一个拼错的名字变成「少了一个能力」。 */
function capabilityList(value, what) {
  const list = String(value).split(',').map(item => item.trim()).filter(item => item.length > 0)
  if (list.length === 0) throw failure('usage', `${what}至少要有一个能力（${CAPABILITIES.join('、')}）`)
  const unknown = list.filter(capability => !CAPABILITIES.includes(capability))
  if (unknown.length > 0) throw failure('usage', `不认识的能力：${unknown.join('、')}（可选：${CAPABILITIES.join('、')}）`)
  return list
}

/** 毫秒时间戳 → 人读的 UTC 时间；没有值就说没有。 */
function when(value, empty = '未知') {
  const ms = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(ms) || ms <= 0) return empty
  return new Date(ms).toISOString()
}

const text = (value, empty = '（未命名）') => (typeof value === 'string' && value.length > 0 ? value : empty)
const capabilitiesOf = device => (Array.isArray(device?.capabilities) && device.capabilities.length > 0 ? device.capabilities.join('、') : '无')

/** 服务端有的把列表直接放在 result 里，有的包一层 { pending } / { devices }：两种都认。 */
const listOf = (result, key) => (Array.isArray(result) ? result : Array.isArray(result?.[key]) ? result[key] : [])

/**
 * 发一个 admin 帧，等同一个 id 的 admin-result。
 * @returns {Promise<object>} 成功时是 result；失败一律抛 failure（not-running / rpc-timeout / 服务端的错误码）。
 */
function admin(socketPath, request) {
  return new Promise((done, fail) => {
    if (!existsSync(socketPath)) { fail(failure('not-running', NOT_RUNNING)); return }
    const decoder = createFrameDecoder({ maxHeaderBytes: DEFAULT_LIMITS.maxFrameBytes })
    const socket = net.connect(socketPath)
    let settled = false
    const settle = (error, result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (error === null) done(result)
      else fail(error)
    }
    const timer = setTimeout(() => settle(failure('rpc-timeout', `连接器没有在 ${ADMIN_TIMEOUT_MS / 1000} 秒内回答。`)), ADMIN_TIMEOUT_MS)
    timer.unref?.()
    socket.on('connect', () => { socket.write(encodeFrame({ t: 'admin', id: ADMIN_ID, ...request })) })
    socket.on('data', chunk => {
      let headers
      try { headers = decoder.push(chunk) } catch (error) { settle(failure('bad-frame', `连接器回了读不懂的帧：${error?.message ?? error}`)); return }
      // 握手帧（challenge 等）不是给命令的：只认同号的 admin-result。
      for (const header of headers) {
        if (header.t !== 'admin-result' || header.id !== ADMIN_ID) continue
        if (header.ok !== true) {
          settle(failure(header.error?.code ?? 'failed', header.error?.message ?? '连接器拒绝了这次操作。'))
          return
        }
        settle(null, header.result ?? {})
        return
      }
    })
    socket.on('error', () => settle(failure('not-running', NOT_RUNNING)))
    socket.on('close', () => settle(failure('failed', '连接器在回答之前断开了。')))
  })
}

function printPending(items) {
  if (items.length === 0) { out('没有等待确认的接入。'); return }
  for (const item of items) {
    out(`${item.index}  ${text(item.name)}（${text(item.deviceId, '（未知设备）')}）  ${text(item.pairingCode, '（无配对码）')}  ${text(item.platform, '（未知平台）')}  到期 ${when(item.expiresAt)}`)
  }
}

function printDevices(devices) {
  if (devices.length === 0) { out('没有登记过的设备。'); return }
  for (const device of devices) {
    const state = device.revokedAt === null || device.revokedAt === undefined
      ? `已信任（最后连接 ${when(device.lastConnectedAt, '从未连接')}）`
      : `已吊销（最后连接 ${when(device.lastConnectedAt, '从未连接')}）`
    out(`${text(device.deviceId, '（未知设备）')}  ${text(device.name)}  ${text(device.platform, '（未知平台）')}  ${capabilitiesOf(device)}  ${state}`)
  }
}

/**
 * @param {string[]} args
 * @returns {Promise<number>}
 */
export async function connector(args) {
  const [action, ...rest] = args
  const layout = resolve()
  const config = await readConfig(layout)
  const socketPath = config.connector.socketPath ?? layout.connectorSocket

  if (action === 'status') {
    const options = parse(rest)
    const result = await admin(socketPath, { action })
    const connected = listOf(result, 'connected')
    const pending = listOf(result, 'pending')
    if (options.json === true) {
      emitJson({ ok: true, enabled: config.connector.enabled, running: true, socketPath, ...(Array.isArray(result) ? {} : result) })
      return EXIT.ok
    }
    out(`连接器：配置${config.connector.enabled ? '已启用' : '已停用'}，正在运行。`)
    out(`套接字：${socketPath}`)
    if (connected.length === 0) out('没有已连接的设备。')
    else for (const device of connected) out(`${text(device.deviceId, '（未知设备）')}  ${text(device.name)}  ${capabilitiesOf(device)}`)
    if (pending.length === 0) out('没有等待确认的接入。')
    else for (const item of pending) out(`待确认 ${item.index}  ${text(item.name)}（${text(item.deviceId, '（未知设备）')}）  配对码 ${text(item.pairingCode, '（无配对码）')}`)
    return EXIT.ok
  }

  if (action === 'pending') {
    const options = parse(rest)
    const result = await admin(socketPath, { action })
    const pending = listOf(result, 'pending')
    if (options.json === true) { emitJson({ ok: true, pending }); return EXIT.ok }
    printPending(pending)
    return EXIT.ok
  }

  if (action === 'devices') {
    const options = parse(rest)
    const result = await admin(socketPath, { action })
    const devices = listOf(result, 'devices')
    if (options.json === true) { emitJson({ ok: true, devices }); return EXIT.ok }
    printDevices(devices)
    return EXIT.ok
  }

  if (action === 'confirm') {
    const options = parse(rest, { strings: ['allow'] })
    const index = pendingIndex(options.positional[0])
    // 不给 --allow 就不带 capabilities：服务端按设备申请的能力授予，命令不替用户做决定。
    const request = options.allow === undefined ? { action, index } : { action, index, capabilities: capabilityList(options.allow, '--allow ') }
    const result = await admin(socketPath, request)
    const device = result?.device
    if (options.json === true) { emitJson({ ok: true, ...result }); return EXIT.ok }
    out(`已确认接入 ${index}：${text(device?.name)}（${text(device?.deviceId, '（未知设备）')}），能力：${capabilitiesOf(device)}。`)
    return EXIT.ok
  }

  if (action === 'cancel') {
    const options = parse(rest)
    const index = pendingIndex(options.positional[0])
    const result = await admin(socketPath, { action, index })
    if (options.json === true) { emitJson({ ok: true, ...result }); return EXIT.ok }
    out(`已拒绝接入 ${index}。`)
    return EXIT.ok
  }

  if (action === 'revoke') {
    const options = parse(rest)
    const deviceId = options.positional[0]
    if (typeof deviceId !== 'string' || deviceId.length === 0) throw failure('usage', USAGE)
    const result = await admin(socketPath, { action, deviceId })
    if (options.json === true) { emitJson({ ok: true, ...result }); return EXIT.ok }
    out(`已吊销设备 ${deviceId}。`)
    return EXIT.ok
  }

  if (action === 'grant') {
    const options = parse(rest)
    const [deviceId, granted] = options.positional
    if (typeof deviceId !== 'string' || deviceId.length === 0 || granted === undefined) throw failure('usage', USAGE)
    const capabilities = capabilityList(granted, '要授予的能力')
    const result = await admin(socketPath, { action, deviceId, capabilities })
    if (options.json === true) { emitJson({ ok: true, ...result }); return EXIT.ok }
    out(`已把 ${deviceId} 的能力改为：${capabilities.join('、')}。`)
    return EXIT.ok
  }

  throw failure('usage', USAGE)
}
