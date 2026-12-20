// Connector 的生产接线：真实的设备库、调用中枢、服务端与本机能力桥。
// 与 Runtime API 一样按需 import：任何一个模块没装好都只让 Connector 起不来，
// 监督进程自己必须照常把 Host 拉起来。
import { createAudit } from '../api/audit.mjs'
import { call, openSession } from '../host-client.mjs'
import { createBridgeServer } from './bridge.mjs'
import { createDeviceStore } from './devices.mjs'
import { createHub } from './hub.mjs'
import { createConnectorServer } from './server.mjs'
import { createCredentialsSink } from './sink.mjs'

const NOOP = Object.freeze({
  bridge: null,
  hub: null,
  server: null,
  attachHost: () => {},
  close: async () => {},
})

/**
 * @param {{layout: object, config: object, log?: (line: string) => void, now?: () => number,
 *   serverFactory?: Function, bridgeFactory?: Function, sinkFactory?: Function}} options
 * @returns {Promise<{bridge: {baseURL: string, token: string}|null, hub: object|null, server: object|null,
 *   attachHost: (host: {baseURL: string, token?: string, ca?: string}) => void, close: () => Promise<void>}>}
 *   起不来就抛错：监督进程决定是记日志继续还是停下。
 */
export async function createRuntimeConnector({ layout, config, log = () => {}, now, serverFactory, bridgeFactory, sinkFactory }) {
  const section = config?.connector ?? {}
  const clock = now ?? (() => Date.now())
  // 显式关掉：返回一个什么都不做的句柄，监督进程照常走同一条路径。
  if (section.enabled === false) return { ...NOOP }

  const store = createDeviceStore(layout, { maxDevices: section.maxDevices, now: clock })
  const audit = createAudit(layout, { now: clock })

  // Connector 比 Host 先起来：Host 就绪之后才知道地址，所以会话按需打开。
  let host = null
  let sessionPromise = null
  const hostSession = () => {
    if (host === null) throw Object.assign(new Error('Host 还没有就绪'), { code: 'host-unavailable' })
    sessionPromise ??= openSession(host).catch(error => { sessionPromise = null; throw error })
    return sessionPromise
  }
  const sink = sinkFactory
    ? sinkFactory({ layout, config: section, now: clock, log })
    : createCredentialsSink({ callHost: async (endpoint, args) => call(await hostSession(), endpoint, args) })

  const hub = createHub({ layout, store, audit, config: section, credentialsSink: sink, now: clock, log })
  const server = await (serverFactory ?? createConnectorServer)({
    layout,
    config: section,
    hub,
    now: clock,
    log,
    allowInsecureHttp: config?.allowInsecureHttp === true,
  })
  let bridge
  try {
    bridge = await (bridgeFactory ?? createBridgeServer)({ hub, config: section, now: clock, log })
  } catch (error) {
    // 桥没起来就不能留着服务端在后台挂着：先收掉再把错误抛给调用方。
    await Promise.resolve(server.close?.()).catch(() => {})
    throw error
  }

  return {
    bridge: { baseURL: bridge.baseURL, token: bridge.token },
    hub,
    server,
    attachHost: info => {
      host = info === null || info === undefined ? null : { baseURL: info.baseURL, token: info.token, ca: info.ca }
      sessionPromise = null
    },
    close: async () => {
      try { await Promise.resolve(bridge.close?.()) }
      finally {
        try { await Promise.resolve(server.close?.()) }
        finally { hub.stop() }
      }
    },
  }
}
