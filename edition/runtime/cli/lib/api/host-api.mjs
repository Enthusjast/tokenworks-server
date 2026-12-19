// Runtime API 的生产接线：把真实的令牌、运行存储、审计、限流、Host 桥与 runner 装进 server.mjs。
// 令牌、运行存储这些模块按需 import：任何一个没装好都只让 API 起不来（调用方会记日志），
// 不能让监督进程本身加载失败——Host 必须照常启动。
import { readFile } from 'node:fs/promises'
import { startApiServer } from './server.mjs'

/** 构建信息里的版本号；读不到就报 unknown（健康检查只用于展示）。 */
async function readVersion(layout) {
  try {
    const build = JSON.parse(await readFile(layout.buildFile, 'utf8'))
    return typeof build?.version === 'string' ? build.version : 'unknown'
  } catch { return 'unknown' }
}

/**
 * @param {{layout: object, config: object, host: {baseURL: string, token?: string, ca?: string},
 *   bridgeFactory?: Function, log?: (line: string) => void, now?: () => number}} options
 * @returns {Promise<{close: () => Promise<void>, runner: object|null, server: object|null}>}
 */
export async function createRuntimeApi({ layout, config, host, bridgeFactory, log = () => {}, now }) {
  const api = config?.api ?? {}
  // 显式关掉：返回一个什么都不做的句柄，监督进程照常走同一条路径。
  if (api.enabled === false) return { close: async () => {}, runner: null, server: null }

  const [tokens, runs, normalize, auditModule, ratelimit, bridgeModule, runnerModule] = await Promise.all([
    import('./tokens.mjs'),
    import('./runs.mjs'),
    import('./normalize.mjs'),
    import('./audit.mjs'),
    import('./ratelimit.mjs'),
    import('./bridge.mjs'),
    import('./runner.mjs'),
  ])
  const clock = now ?? (() => Date.now())
  const bridge = (bridgeFactory ?? bridgeModule.createHostBridge)({ baseURL: host?.baseURL, token: host?.token, ca: host?.ca })
  const audit = auditModule.createAudit(layout, { now: clock })
  const limiter = ratelimit.createRateLimiter({
    perMinute: api.rateLimit?.perMinute ?? 120,
    burst: api.rateLimit?.burst ?? 30,
    now: clock,
  })
  const runner = runnerModule.createRunner({ layout, bridge, config: api, audit, store: runs, normalize, emit: () => {}, now: clock })
  await runner.start?.()

  let server
  try {
    server = await startApiServer({
      layout,
      config: api,
      tokens,
      runs,
      runner,
      bridge,
      audit,
      limiter,
      now: clock,
      log,
      allowInsecureHttp: config?.allowInsecureHttp === true,
      runtimeVersion: await readVersion(layout),
    })
  } catch (error) {
    // 接口没起来就不能留着 runner 在后台跑：先收掉再把错误抛给调用方。
    await Promise.resolve(runner.stop?.()).catch(() => {})
    throw error
  }

  return {
    runner,
    server,
    close: async () => {
      try { await server.close() } finally { await Promise.resolve(runner.stop?.()).catch(() => {}) }
    },
  }
}
