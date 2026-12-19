// watch（§9.1、§10.4）：确认中心的事件流——设备接入、owner 确认、审批、远程通道状态。
// Host 的推送通道是 WebSocket，命令这边走轮询：每秒取一次 `tokenworksRemote/events`，按 seq 增量输出；
// 状态快照变了也输出一行。Ctrl-C 正常结束（退出码 0）。
import { EXIT, failure } from '../errors.mjs'
import { call } from '../host-client.mjs'
import { parseMachineOptions, seconds } from '../options.mjs'
import { emitJsonLine, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { hostSession } from '../session.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** 事件的一行人话：把最常见的几个字段拼起来，没有就只给类型。 */
function summarize(event) {
  const parts = []
  for (const key of ['kind', 'title', 'deviceId', 'state', 'reason', 'id']) {
    if (typeof event[key] === 'string' && event[key].length > 0) parts.push(`${key}=${event[key]}`)
  }
  return parts.join(' ')
}

export async function watch(args) {
  const options = parseMachineOptions(args, { booleans: ['once'], strings: ['since', 'timeout', 'interval'] })
  const layout = resolve()
  let session = (await hostSession(layout)).session
  let since
  if (options.since !== undefined) {
    since = Number(options.since)
    if (!Number.isInteger(since) || since < 0) throw failure('usage', '--since 必须是非负整数（事件序号）')
  }
  const intervalMs = options.interval === undefined ? 1000 : Number(options.interval)
  if (!Number.isInteger(intervalMs) || intervalMs < 200 || intervalMs > 60_000) throw failure('usage', '--interval 必须是 200–60000 毫秒')
  const deadline = options.timeout === undefined ? null : Date.now() + seconds(options.timeout, 0) * 1000
  const json = options.json === true
  const line = (type, value) => {
    if (json) emitJsonLine({ type, ...value })
    else if (type === 'state') out(`状态 ${JSON.stringify(value.state)}`)
    else out(`${value.event.at ?? ''}  ${value.event.type}  ${summarize(value.event)}`.trimEnd())
  }
  const expired = () => options.once === true || (deadline !== null && Date.now() >= deadline)
  process.once('SIGINT', () => process.exit(EXIT.ok))

  let previous
  for (;;) {
    let snapshot
    try {
      snapshot = await call(session, 'tokenworksRemote/events', since === undefined ? {} : { since }, { timeoutMs: 20_000 })
    } catch (error) {
      // 连接凭据过期或代理断了一下：换一张凭据再试；Host 停了（not-running）就照实报错。
      if (error?.code !== 'rpc-transport' || expired()) throw error
      await sleep(intervalMs)
      session = (await hostSession(layout)).session
      continue
    }
    since = snapshot.seq
    const state = snapshot.state ?? null
    if (JSON.stringify(state) !== previous) {
      previous = JSON.stringify(state)
      line('state', { state })
    }
    for (const event of Array.isArray(snapshot.events) ? snapshot.events : []) line('event', { event })
    if (expired()) return EXIT.ok
    await sleep(intervalMs)
  }
}
