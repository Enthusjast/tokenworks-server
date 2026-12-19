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
