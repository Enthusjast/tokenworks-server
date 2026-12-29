// 以 ACP 方式运行 qoderclicn：标准输入输出上的 JSON-RPC，见 https://docs.qoder.cn/cli/acp 。
// 自带工具全部关闭，只留 mcp_call、mcp_get、mcp_list 用来转交词元工坊的工具；出现别的工具就立即停止。
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { WORK_BASE, childEnvironment, workPrefix } from './one-shot.js'
import { SERVER } from './tool-bridge.js'
import { removeTraces } from './traces.js'
import { SYSTEM } from './transcript.js'

const GATEWAY = new Set(['mcp_call', 'mcp_get', 'mcp_list'])
const GRACE_MS = 2_000
const MAX_LINE = 32 * 1024 * 1024
/** Qoder 默认只等工具 300 秒，用户晚点确认就会作废。实测这个官方设置有效。 */
export const TOOL_WAIT_MS = 60 * 60_000

export const acpArgs = (configFile, contextWindow) => [
  '--acp',
  '--tools', '',
  '--disallowed-tools', 'ImageUnderstand',
  '--strict-mcp-config', ...(configFile ? ['--mcp-config', configFile, '--allowed-tools', `mcp__${SERVER}`] : []),
  '--setting-sources', '',
  '--disable-builtin-skills',
  // 不指定时 CLI 按 200K 压缩对话，前面的内容会丢。
  ...(contextWindow ? ['--context-window', String(contextWindow)] : []),
  '--system-prompt', SYSTEM,
]

export class AcpError extends Error {
  constructor(code, detail) { super(code); this.code = code; this.detail = detail }
}

/** 启动并建好会话。onUpdate(update) 收到流式内容。返回 { models, configOptions, prompt(text), setModel(id), setConfigOption(id, value), close() }。 */
export async function openAcp({ subprocess, cliPath, configDir, mcp, contextWindow, onUpdate = () => {}, startMs = 25_000, configMs = 2_000, signal }) {
  signal?.throwIfAborted()
  const work = await mkdtemp(join(WORK_BASE, workPrefix(configDir)))
  const cwd = join(work, 'cwd'), temp = join(work, 'tmp')
  const stop = new AbortController()
  const pending = new Map()
  let child, next = 0, failure, sessionId, closing
  // 当前可用的配置项（模式、模型、思考强度）。换模型或改配置后 Qoder 会重新发一遍。
  let configOptions = []
  let configChanged = () => {}
  const fail = error => {
    failure ??= error
    for (const { reject } of pending.values()) reject(failure)
    pending.clear()
    configChanged()
    stop.abort()
  }
  const write = message => { try { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`) } catch { /* 进程已退出，由 done 处理 */ } }
  const call = (method, params) => new Promise((resolve, reject) => {
    if (failure) return reject(failure)
    const id = ++next
    pending.set(id, { resolve, reject })
    write({ id, method, params })
  })

  function receive(message) {
    if (message.method && message.id !== undefined) {
      // Qoder 不该向我们要权限或文件：允许的工具已预先放行，其余一律拒绝。
      if (message.method === 'session/request_permission') {
        const reject = message.params?.options?.find(option => /^reject/.test(option.kind))
        return write({ id: message.id, result: { outcome: reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' } } })
      }
      return write({ id: message.id, error: { code: -32601, message: 'Not supported' } })
    }
    if (message.id !== undefined) {
      const waiter = pending.get(message.id)
      pending.delete(message.id)
      if (!waiter) return
      if (message.error) waiter.reject(new AcpError(message.error.code === -32000 ? 'not_signed_in' : 'rpc', message.error))
      else waiter.resolve(message.result)
      return
    }
    const update = message.method === 'session/update' ? message.params?.update : undefined
    if (!update) return
    if (update.sessionUpdate === 'config_option_update') { configOptions = update.configOptions ?? configOptions; return configChanged() }
    if (update.sessionUpdate === 'tool_call' && !GATEWAY.has(update._meta?.qoder?.toolName)) return fail(new AcpError('not_isolated'))
    onUpdate(update)
  }

  function close() {
    return closing ??= (async () => {
      // 请 Qoder 删掉自己存的这段会话，再结束进程；日志里的那份由 traces.js 删除。
      if (sessionId && !failure) write({ method: 'session/cancel', params: { sessionId } })
      if (sessionId && !failure) await Promise.race([call('session/delete', { sessionId }).catch(() => {}), new Promise(resolve => setTimeout(resolve, 1_000))])
      fail(new AcpError('closed'))
      if (child) { child.terminate(); await child.waitForExit(AbortSignal.timeout(GRACE_MS * 3)).catch(() => false) }
      await removeTraces(configDir, work)
      await rm(work, { recursive: true, force: true, maxRetries: 10 }).catch(() => {})
    })()
  }
  const onAbort = () => fail(new AcpError('cancelled'))
  const timer = setTimeout(() => fail(new AcpError('start_timeout')), startMs)
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    await mkdir(cwd); await mkdir(temp)
    let configFile
    if (mcp) {
      configFile = join(work, 'mcp.json')
      await writeFile(configFile, JSON.stringify({ mcpServers: { [SERVER]: { ...mcp, timeout: TOOL_WAIT_MS } } }), { mode: 0o600 })
      await chmod(configFile, 0o600)
    }
    if (failure) throw failure
    try {
      child = subprocess.spawn({
        argv: [cliPath, ...acpArgs(configFile, contextWindow)], cwd, graceMs: GRACE_MS, signal: stop.signal,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 1024 } },
        env: { ...childEnvironment(configDir), TMPDIR: temp, TMP: temp, TEMP: temp },
      })
    } catch { throw new AcpError('not_installed') }
    child.stdin.on('error', () => {})
    readMessages(child.stdout, receive, () => fail(new AcpError('too_large')))
    child.done.then(exit => {
      const text = child.collected?.stderr?.readFrom(0).text ?? ''
      fail(new AcpError(exit.exitCode === 41 || /Not logged in/.test(text) ? 'not_signed_in' : exit.exitCode === 127 ? 'not_installed' : 'exited'))
    }, () => fail(new AcpError('not_installed')))
    await call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
    const session = await call('session/new', { cwd, mcpServers: [] })
    sessionId = session.sessionId
    configOptions = session.configOptions ?? []
    return {
      models: session.models?.availableModels ?? [],
      get configOptions() { return configOptions },
      /** 返回这个模型的配置项。实测 Qoder 先发配置再应答；万一反过来就等一下，等不到当作没有，不用上一个模型的（议题 71）。 */
      async setModel(modelId) {
        await call('session/set_model', { sessionId, modelId })
        const other = () => { const current = configOptions.find(row => row?.id === 'model')?.currentValue; return current !== undefined && current !== modelId }
        const until = Date.now() + configMs
        while (other() && !failure && Date.now() < until) {
          let timer
          await new Promise(resolve => { configChanged = resolve; timer = setTimeout(resolve, until - Date.now()) })
          clearTimeout(timer)
        }
        if (failure) throw failure
        if (other()) configOptions = []
        return configOptions
      },
      setConfigOption: async (configId, value) => { configOptions = (await call('session/set_config_option', { sessionId, configId, value }))?.configOptions ?? configOptions; return configOptions },
      prompt: text => call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }),
      get failed() { return failure !== undefined },
      stop: () => fail(new AcpError('cancelled')),
      close,
    }
  } catch (error) {
    await close()
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

function readMessages(stream, onMessage, onOverflow) {
  const decoder = new StringDecoder('utf8')
  let parts = [], size = 0
  stream.on('error', () => {})
  stream.on('data', chunk => {
    const lines = decoder.write(chunk).split('\n')
    for (const [index, text] of lines.entries()) {
      parts.push(text); size += text.length
      if (size > MAX_LINE) { parts = []; size = 0; return onOverflow() }
      if (index === lines.length - 1) break
      const line = parts.join('')
      parts = []; size = 0
      let message
      try { message = JSON.parse(line) } catch { continue } // 非 JSON 行忽略，也不记录
      if (message && typeof message === 'object') onMessage(message)
    }
  })
}
