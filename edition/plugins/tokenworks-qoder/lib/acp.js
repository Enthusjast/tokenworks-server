// 以 ACP 方式运行 qoderclicn：标准输入输出上的 JSON-RPC，见 https://docs.qoder.cn/cli/acp 。
// 自带工具全部关闭，只留 mcp_call、mcp_get、mcp_list 用来转交词元工坊的工具。有的模型不经 mcp_call，直接用
// mcp__tokenworks__<名称> 调用，效果相同，也放行；出现别的工具就立即停止。
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { WORK_BASE, childEnvironment, workPrefix } from './one-shot.js'
import { SERVER } from './tool-bridge.js'
import { removeTraces } from './traces.js'

const GATEWAY = new Set(['mcp_call', 'mcp_get', 'mcp_list'])
const OURS = `mcp__${SERVER}__`
/**
 * --strict-mcp-config 下只有我们这一个 MCP 服务，这个前缀的调用只会到 tool-bridge.js：没提供的工具在那里被拒绝，
 * 提供了的仍由词元工坊确认和执行。所以只认前缀，不用核对名称：名称写错时模型收到错误，可以改正。
 */
const isExpected = (name, hasBridge) => GATEWAY.has(name) || (hasBridge && typeof name === 'string' && name.startsWith(OURS) && name.length > OURS.length)
const GRACE_MS = 2_000
const MAX_LINE = 32 * 1024 * 1024
/** 取消后 Qoder 迟迟不应答时，别让读取一直挂着。 */
const CANCEL_MS = 5_000
/** Qoder 默认只等工具 300 秒，用户晚点确认就会作废。实测这个官方设置有效。 */
export const TOOL_WAIT_MS = 60 * 60_000

export const acpArgs = (configFile, contextWindow, systemPromptFile) => [
  '--acp',
  '--tools', '',
  '--disallowed-tools', 'ImageUnderstand',
  '--strict-mcp-config', ...(configFile ? ['--mcp-config', configFile, '--allowed-tools', `mcp__${SERVER}`] : []),
  '--setting-sources', '',
  '--disable-builtin-skills',
  // 不指定时 CLI 按 200K 压缩对话，前面的内容会丢。
  ...(contextWindow ? ['--context-window', String(contextWindow)] : []),
  // 系统提示和工具说明走文件：不占命令行长度，本机其他程序也看不到内容。
  ...(systemPromptFile ? ['--system-prompt-file', systemPromptFile] : []),
]

export class AcpError extends Error {
  constructor(code, detail) { super(code); this.code = code; this.detail = detail }
}

/**
 * 启动并建好会话。onUpdate(update) 收到流式内容。
 * 返回 { models, configOptions, prompt(content), cancel(), prompting, inMessage, setModel(id), setConfigOption(id, value), close() }。
 * systemPrompt 放进 Qoder 的系统提示；旧版 CLI 不认识 --system-prompt-file 时自动退回「随第一条消息发送」，inMessage 为 true。
 */
export async function openAcp(options) {
  if (!options.systemPrompt) return openSession(options)
  try {
    return await openSession(options)
  } catch (error) {
    if (!error?.unknownOption) throw error
    return openSession({ ...options, systemPrompt: undefined, inMessage: true })
  }
}

async function openSession({ subprocess, cliPath, configDir, mcp, contextWindow, systemPrompt, inMessage = false, onUpdate = () => {}, onSpawn, startMs = 25_000, configMs = 2_000, signal }) {
  signal?.throwIfAborted()
  const work = await mkdtemp(join(WORK_BASE, workPrefix(configDir)))
  const cwd = join(work, 'cwd'), temp = join(work, 'tmp')
  const stop = new AbortController()
  const pending = new Map()
  let child, next = 0, failure, sessionId, closing, prompting = false, cancelTimer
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
    if (update.sessionUpdate === 'tool_call') {
      const name = update._meta?.qoder?.toolName
      // 只带上工具名，方便查原因；参数可能含对话内容，不带。
      if (!isExpected(name, Boolean(mcp))) return fail(new AcpError('not_isolated', name))
    }
    onUpdate(update)
  }

  function close() {
    return closing ??= (async () => {
      clearTimeout(cancelTimer)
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
    let promptFile
    if (systemPrompt) {
      promptFile = join(work, 'system-prompt.txt')
      await writeFile(promptFile, systemPrompt, { mode: 0o600 })
      await chmod(promptFile, 0o600)
    }
    if (failure) throw failure
    try {
      child = subprocess.spawn({
        argv: [cliPath, ...acpArgs(configFile, contextWindow, promptFile)], cwd, graceMs: GRACE_MS, signal: stop.signal,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 1024 } },
        env: { ...childEnvironment(configDir), TMPDIR: temp, TMP: temp, TEMP: temp },
      })
    } catch { throw new AcpError('not_installed') }
    onSpawn?.(child.done.then(() => {}, () => {}))
    child.stdin.on('error', () => {})
    readMessages(child.stdout, receive, () => fail(new AcpError('too_large')))
    child.done.then(exit => {
      const text = child.collected?.stderr?.readFrom(0).text ?? ''
      // 旧版 CLI 不认识 --system-prompt-file 时会直接报错退出，交给 openAcp 换一种传法重试。
      const unknownOption = /unknown option/i.test(text)
      fail(Object.assign(new AcpError(exit.exitCode === 41 || /Not logged in/.test(text) ? 'not_signed_in' : exit.exitCode === 127 ? 'not_installed' : 'exited'), { unknownOption }))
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
      /** 按顺序发送 ACP 的 prompt 内容块（文字、图片）。 */
      prompt: content => {
        prompting = true
        return call('session/prompt', { sessionId, prompt: content }).finally(() => { prompting = false; clearTimeout(cancelTimer); cancelTimer = undefined })
      },
      /** 只取消当前这一轮，保留会话和已经输出的内容。实测取消后同一 sessionId 可以继续 prompt。 */
      cancel() {
        if (!sessionId || failure || !prompting) return
        write({ method: 'session/cancel', params: { sessionId } })
        cancelTimer ??= setTimeout(() => fail(new AcpError('cancelled')), CANCEL_MS)
        cancelTimer.unref?.()
      },
      get prompting() { return prompting },
      inMessage,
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
