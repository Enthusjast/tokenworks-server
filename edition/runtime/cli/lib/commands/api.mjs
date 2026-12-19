// api status|token（Runtime API 的运维出口）：看接口是否在跑、签发与吊销作用域令牌。
// 令牌明文只在签发时打印一次（存的是哈希），所以 create 的输出必须提醒立刻保存。
import { existsSync } from 'node:fs'
import path from 'node:path'
import { readConfig } from '../config.mjs'
import { EXIT, failure } from '../errors.mjs'
import { emitJson, out } from '../output.mjs'
import { resolve } from '../paths.mjs'
import { runningState } from '../state.mjs'

const USAGE = `用法：
  tokenworks api status [--json]
  tokenworks api token create --name <名字> --scope <a,b> [--ttl <秒|1h|30m|7d>] [--workspace-root <目录>]… [--json]
  tokenworks api token list [--json]
  tokenworks api token revoke <id> [--json]`

/** 默认有效期：一小时。长期令牌不该是默认值。 */
const DEFAULT_TTL_SECONDS = 3600
const TTL_UNITS = Object.freeze({ s: 1, m: 60, h: 3600, d: 86400 })

/** 自己解析：--workspace-root 可以重复出现，通用解析器只留最后一个值。 */
function parseArgs(args) {
  const options = { json: false, name: undefined, scope: undefined, ttl: undefined, workspaceRoots: [], positional: [] }
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--json') { options.json = true; continue }
    if (arg === '--output') {
      const value = args[++index]
      if (value !== 'json') throw failure('usage', '--output 只支持 json')
      options.json = true
      continue
    }
    if (arg === '--output=json') { options.json = true; continue }
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg)
    if (match === null) { options.positional.push(arg); continue }
    const [, name, inline] = match
    const value = inline ?? args[++index]
    if (value === undefined) throw failure('usage', `--${name} 需要一个值`)
    if (name === 'workspace-root') options.workspaceRoots.push(value)
    else if (name === 'name' || name === 'scope' || name === 'ttl') options[name] = value
    else throw failure('usage', `不认识的选项 --${name}`)
  }
  return options
}

/** `--ttl 3600` / `--ttl 1h` / `--ttl 30m` / `--ttl 7d`。 */
function ttlSeconds(value) {
  if (value === undefined) return DEFAULT_TTL_SECONDS
  const match = /^(\d+)([smhd]?)$/.exec(String(value).trim())
  if (match === null) throw failure('usage', '--ttl 必须是秒数，或 1h、30m、7d 这样的写法')
  const seconds = Number(match[1]) * TTL_UNITS[match[2] === '' ? 's' : match[2]]
  if (!Number.isSafeInteger(seconds) || seconds <= 0) throw failure('usage', '--ttl 必须是正数')
  return seconds
}

async function status(args) {
  const options = parseArgs(args)
  const layout = resolve()
  const config = await readConfig(layout)
  const { state, running } = await runningState(layout)
  const socketPath = config.api.socketPath ?? layout.apiSocket
  const { listTokens } = await import('../api/tokens.mjs')
  const tokens = await listTokens(layout)
  const document = {
    ok: true,
    enabled: config.api.enabled,
    running: running && state?.phase === 'ready',
    socketPath,
    socketExists: existsSync(socketPath),
    listen: config.api.listen,
    tokens: tokens.length,
  }
  if (options.json) { emitJson(document); return EXIT.ok }
  out(`Runtime API：${document.enabled ? '已启用' : '已停用'}`)
  out(`套接字：${socketPath}${document.socketExists ? '（已存在）' : '（不存在）'}`)
  out(document.listen === null ? 'TCP 监听：未配置' : `TCP 监听：${document.listen.host}:${document.listen.port}`)
  out(`令牌：${document.tokens} 个`)
  if (!document.running) out('Host 没有在运行，接口不会响应。')
  return EXIT.ok
}

async function tokenCreate(args) {
  const options = parseArgs(args)
  if (typeof options.name !== 'string' || options.name.length === 0) throw failure('usage', USAGE)
  if (typeof options.scope !== 'string' || options.scope.length === 0) throw failure('usage', USAGE)
  for (const root of options.workspaceRoots) {
    if (!path.isAbsolute(root)) throw failure('usage', `--workspace-root 必须是绝对路径：${root}`)
  }
  const layout = resolve()
  // 作用域在这里就校验：签发失败不该留下半截输出。
  const { createToken, parseScopes } = await import('../api/tokens.mjs')
  const scopes = parseScopes(options.scope)
  const { record, secret } = await createToken(layout, {
    name: options.name,
    scopes,
    ttlSeconds: ttlSeconds(options.ttl),
    workspaceRoots: options.workspaceRoots.length > 0 ? options.workspaceRoots : null,
  })
  if (options.json) { emitJson({ ok: true, token: record, secret }); return EXIT.ok }
  out(`令牌：${secret}`)
  out('这个令牌只显示这一次，现在就保存好；之后只能看到它的编号和作用域，丢了就重新签发一个。')
  out(`编号：${record.id}；作用域：${record.scopes.join(', ')}；到期：${record.expiresAt ?? '不过期'}`)
  return EXIT.ok
}

async function tokenList(args) {
  const options = parseArgs(args)
  const layout = resolve()
  const { listTokens } = await import('../api/tokens.mjs')
  const tokens = await listTokens(layout)
  if (options.json) { emitJson({ ok: true, tokens }); return EXIT.ok }
  if (tokens.length === 0) { out('还没有签发过令牌。'); return EXIT.ok }
  for (const record of tokens) {
    const state = record.revokedAt !== null ? `已吊销（${record.revokedAt}）` : (record.expiresAt === null ? '不过期' : `到期 ${record.expiresAt}`)
    out(`${record.id}  ${record.name}  ${record.scopes.join(',')}  ${state}`)
  }
  return EXIT.ok
}

async function tokenRevoke(args) {
  const options = parseArgs(args)
  const [id] = options.positional
  if (typeof id !== 'string' || id.length === 0) throw failure('usage', USAGE)
  const layout = resolve()
  const { revokeToken } = await import('../api/tokens.mjs')
  const record = await revokeToken(layout, id)
  if (options.json) { emitJson({ ok: true, token: record }); return EXIT.ok }
  out(`已吊销 ${record.id}。`)
  return EXIT.ok
}

/** @param {string[]} args */
export async function api(args) {
  const [action, ...rest] = args
  if (action === 'status') return status(rest)
  if (action === 'token') {
    const [sub, ...rest2] = rest
    if (sub === 'create') return tokenCreate(rest2)
    if (sub === 'list') return tokenList(rest2)
    if (sub === 'revoke') return tokenRevoke(rest2)
  }
  throw failure('usage', USAGE)
}
