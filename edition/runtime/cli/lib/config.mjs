// 用户配置（`~/.config/tokenworks/runtime.json`，0644）。
// publicUrl、trustedHosts、tls 供自备反向代理的用户使用，默认全空；Runtime 自己不对外监听。
import { readFile } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'

export const DEFAULT_CONFIG = Object.freeze({
  port: 3080,
  host: '127.0.0.1',
  publicUrl: null,
  trustedHosts: [],
  tls: null,
  extraPatches: [],
  env: {},
  /** 无浏览器时由监督进程按健康检查确认校园配置（§17 第 3 项；关掉就回到「只有渲染器确认才提交」）。 */
  confirmConfiguration: true,
  /** 手机远程的私钥包装口令文件（§10.1 方案 A）；文件须 0600。 */
  remotePassphraseFile: null,
  /** 开发用：允许在没有 TLS 的非回环地址上监听（§10.3）。默认关：明文监听会把凭据和对话暴露给网络上的人。 */
  allowInsecureHttp: false,
  /** Runtime API（/runtime/v1）：默认只开本机 Unix 套接字；listen 非空才对外监听。 */
  api: Object.freeze({
    enabled: true,
    /** null = 用布局里的 <stateHome>/api.sock。 */
    socketPath: null,
    /** null | { host, port }；port 为 0 表示让系统挑一个空闲端口。 */
    listen: null,
    /** null | { cert, key }；给了就走 https。 */
    tls: null,
    /** 空数组 = 只允许布局里的 <dataHome>/api-workspaces。 */
    workspaceRoots: Object.freeze([]),
    maxConcurrentRuns: 4,
    maxRunSeconds: 3600,
    maxInputBytes: 262144,
    artifactMaxBytes: 67108864,
    artifactScanMaxFiles: 20000,
    rateLimit: Object.freeze({ perMinute: 120, burst: 30 }),
    waitTimeoutMs: 20000,
  }),
  /** 连接器（tokenworks-connector/1）：桌面端接进来拿本机能力。默认只开本机 Unix 套接字。 */
  connector: Object.freeze({
    enabled: true,
    /** null = 用布局里的 <stateHome>/connector.sock。 */
    socketPath: null,
    /** null | { host, port }；port 为 0 表示让系统挑一个空闲端口。 */
    listen: null,
    /** null | { cert, key }；给了就走 TLS。 */
    tls: null,
    /** 安全存储默认不开放：它是设备上的密钥盒，只有用户明确打开才给。 */
    allowSecureStorage: false,
    /** 凭据迁移默认不开放：凭据包离开本机必须由用户点头。 */
    allowCredentials: false,
    maxDevices: 5,
    resumeWindowMs: 120000,
    defaultTimeoutMs: 30000,
    maxTimeoutMs: 600000,
    enrollTimeoutMs: 120000,
  }),
})

const fail = message => { throw Object.assign(new Error(message), { code: 'invalid-config' }) }

/** 监听地址只接受一个具体地址：通配（未指定）地址会让端口对本机所有网卡开放（事实 3、§8.1）。 */
const UNSPECIFIED = new Set(['0.0.0.0', '::', '::0', '0:0:0:0:0:0:0:0'])

/**
 * 校验监听地址。
 * @param {unknown} host
 * @returns {string}
 */
export function concreteHost(host) {
  if (typeof host !== 'string' || net.isIP(host) === 0 || UNSPECIFIED.has(host)) {
    throw Object.assign(new Error('host 必须是一个具体的 IP 地址（不接受通配符）'), { code: 'invalid-config' })
  }
  return host
}

const API_POSITIVE_INTEGERS = Object.freeze(['maxConcurrentRuns', 'maxRunSeconds', 'maxInputBytes', 'artifactMaxBytes', 'artifactScanMaxFiles', 'waitTimeoutMs'])
const CONNECTOR_POSITIVE_INTEGERS = Object.freeze(['maxDevices', 'resumeWindowMs', 'defaultTimeoutMs', 'maxTimeoutMs', 'enrollTimeoutMs'])

/** 校验 connector 段；返回一份新的对象（默认值是冻结的，不能把引用直接发出去）。 */
function validateConnector(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('connector 必须是一个 JSON 对象')
  const unknown = Object.keys(raw).filter(key => !Object.hasOwn(DEFAULT_CONFIG.connector, key))
  if (unknown.length > 0) fail(`connector 里有不认识的字段：${unknown.join('、')}`)
  const connector = { ...DEFAULT_CONFIG.connector, ...raw }
  if (typeof connector.enabled !== 'boolean') fail('connector.enabled 必须是布尔值')
  if (connector.socketPath !== null && (typeof connector.socketPath !== 'string' || !path.isAbsolute(connector.socketPath))) {
    fail('connector.socketPath 必须是绝对路径或 null')
  }
  if (connector.listen !== null) {
    if (typeof connector.listen !== 'object' || Array.isArray(connector.listen)) fail('connector.listen 必须是 { host, port } 或 null')
    concreteHost(connector.listen.host)
    if (!Number.isInteger(connector.listen.port) || connector.listen.port < 0 || connector.listen.port > 65535) {
      fail('connector.listen.port 必须是 0–65535 的整数')
    }
    connector.listen = { host: connector.listen.host, port: connector.listen.port }
  }
  if (connector.tls !== null && (typeof connector.tls !== 'object' || Array.isArray(connector.tls)
    || typeof connector.tls.cert !== 'string' || typeof connector.tls.key !== 'string')) fail('connector.tls 必须是 { cert, key } 或 null')
  for (const key of ['allowSecureStorage', 'allowCredentials']) {
    if (typeof connector[key] !== 'boolean') fail(`connector.${key} 必须是布尔值`)
  }
  for (const key of CONNECTOR_POSITIVE_INTEGERS) {
    if (!Number.isInteger(connector[key]) || connector[key] <= 0) fail(`connector.${key} 必须是正整数`)
  }
  return connector
}

/** 校验 api 段；返回一份新的对象（默认值是冻结的，不能把引用直接发出去）。 */
function validateApi(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('api 必须是一个 JSON 对象')
  const unknown = Object.keys(raw).filter(key => !Object.hasOwn(DEFAULT_CONFIG.api, key))
  if (unknown.length > 0) fail(`api 里有不认识的字段：${unknown.join('、')}`)
  const api = { ...DEFAULT_CONFIG.api, ...raw }
  if (typeof api.enabled !== 'boolean') fail('api.enabled 必须是布尔值')
  if (api.socketPath !== null && (typeof api.socketPath !== 'string' || !path.isAbsolute(api.socketPath))) fail('api.socketPath 必须是绝对路径或 null')
  if (api.listen !== null) {
    if (typeof api.listen !== 'object' || Array.isArray(api.listen)) fail('api.listen 必须是 { host, port } 或 null')
    concreteHost(api.listen.host)
    if (!Number.isInteger(api.listen.port) || api.listen.port < 0 || api.listen.port > 65535) fail('api.listen.port 必须是 0–65535 的整数')
    api.listen = { host: api.listen.host, port: api.listen.port }
  }
  if (api.tls !== null && (typeof api.tls !== 'object' || Array.isArray(api.tls)
    || typeof api.tls.cert !== 'string' || typeof api.tls.key !== 'string')) fail('api.tls 必须是 { cert, key } 或 null')
  if (!Array.isArray(api.workspaceRoots) || api.workspaceRoots.some(root => typeof root !== 'string' || !path.isAbsolute(root))) {
    fail('api.workspaceRoots 必须是绝对路径数组')
  }
  for (const key of API_POSITIVE_INTEGERS) {
    if (!Number.isInteger(api[key]) || api[key] <= 0) fail(`api.${key} 必须是正整数`)
  }
  if (api.rateLimit === null || typeof api.rateLimit !== 'object' || Array.isArray(api.rateLimit)) fail('api.rateLimit 必须是 { perMinute, burst }')
  const unknownRate = Object.keys(api.rateLimit).filter(key => key !== 'perMinute' && key !== 'burst')
  if (unknownRate.length > 0) fail(`api.rateLimit 里有不认识的字段：${unknownRate.join('、')}`)
  for (const key of ['perMinute', 'burst']) {
    if (!Number.isInteger(api.rateLimit[key]) || api.rateLimit[key] <= 0) fail(`api.rateLimit.${key} 必须是正整数`)
  }
  api.rateLimit = { perMinute: api.rateLimit.perMinute, burst: api.rateLimit.burst }
  api.workspaceRoots = [...api.workspaceRoots]
  return api
}

/** 校验一份配置（读文件、写文件前都过这一关）。 */
export function validateConfig(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('配置文件必须是一个 JSON 对象')
  const unknown = Object.keys(raw).filter(key => !Object.hasOwn(DEFAULT_CONFIG, key))
  if (unknown.length > 0) fail(`配置文件里有不认识的字段：${unknown.join('、')}`)
  const config = { ...DEFAULT_CONFIG, ...raw }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) fail('port 必须是 1–65535 的整数')
  // --host 只接受一个具体地址，不接受通配符（事实 3）。
  concreteHost(config.host)
  if (config.publicUrl !== null && (typeof config.publicUrl !== 'string' || !/^https?:\/\//.test(config.publicUrl))) fail('publicUrl 必须是 http(s) 地址或 null')
  if (!Array.isArray(config.trustedHosts) || config.trustedHosts.some(host => typeof host !== 'string' || host.length === 0)) fail('trustedHosts 必须是字符串数组')
  // ca 可选：证书不是自签的时候，命令连自己的 Host 要用它来验证（默认就信 cert 本身）。
  if (config.tls !== null && (typeof config.tls !== 'object' || typeof config.tls.cert !== 'string' || typeof config.tls.key !== 'string'
    || (config.tls.ca !== undefined && typeof config.tls.ca !== 'string'))) {
    fail('tls 必须是 { cert, key, ca? } 或 null')
  }
  if (!Array.isArray(config.extraPatches) || config.extraPatches.some(file => typeof file !== 'string' || !path.isAbsolute(file))) {
    fail('extraPatches 必须是绝对路径数组')
  }
  if (config.env === null || typeof config.env !== 'object' || Array.isArray(config.env)
    || Object.values(config.env).some(value => typeof value !== 'string')) fail('env 必须是字符串到字符串的对象')
  if (typeof config.confirmConfiguration !== 'boolean') fail('confirmConfiguration 必须是布尔值')
  if (config.remotePassphraseFile !== null && (typeof config.remotePassphraseFile !== 'string' || !path.isAbsolute(config.remotePassphraseFile))) {
    fail('remotePassphraseFile 必须是绝对路径或 null')
  }
  if (typeof config.allowInsecureHttp !== 'boolean') fail('allowInsecureHttp 必须是布尔值')
  // api 段单独校验：默认值是冻结对象，这里换一份可用的新对象。
  config.api = validateApi(raw.api === undefined ? {} : raw.api)
  // connector 段同样单独校验：默认值是冻结对象，这里换一份可用的新对象。
  config.connector = validateConnector(raw.connector === undefined ? {} : raw.connector)
  return config
}

/**
 * TLS 模式下命令连自己的 Host 要信任的证书（PEM 内容）：默认就是 tls.cert 本身（自签），也可以用 tls.ca 指 CA。
 * @returns {Promise<string|undefined>}
 */
export async function trustedCa(config) {
  if (config.tls === null) return undefined
  const file = config.tls.ca ?? config.tls.cert
  try { return await readFile(file, 'utf8') } catch (error) { fail(`读不到 TLS 证书 ${file}：${error?.code ?? error}`) }
}

/**
 * 读用户配置；文件不存在时用默认值。
 * @returns {Promise<typeof DEFAULT_CONFIG>}
 */
export async function readConfig(layout) {
  let text
  try { text = await readFile(layout.configFile, 'utf8') } catch (error) {
    if (error?.code === 'ENOENT') return { ...DEFAULT_CONFIG }
    throw error
  }
  let raw
  try { raw = JSON.parse(text) } catch { fail(`${layout.configFile} 不是合法的 JSON`) }
  return validateConfig(raw)
}
