// Antigravity CLI (agy acp) ACP 传输层与运行期隔离探针。
// 遵循 0.3.5 ACP 基线规范与 reports/ANTIGRAVITY-ACP-PROBE.md 实测结论：
// 1. Web Streams ndJsonStream(output, input)：output = Writable.toWeb(stdin)，input = Readable.toWeb(stdout)。
// 2. 原始帧 tap 默认关闭；开启时在单个 TransformStream 内做按 \n 拆行的有界缓冲 + 严格白名单字段投影（绝不落 value 正文或 base64）。
// 3. 区分「单轮取消（session/cancel 保留会话）」与「会话销毁（session/close + 能力门控 session/delete）」。
// 4. 运行期隔离探针（fail-closed）：校验 params.sessionId === currentSessionId、非空 toolCallId、每会话 allowedToolCallIds 状态机（含 tool_call_update），工具白名单与本次会话下发清单同源派生（degraded 模式下为空集）。
import { contextOverflow } from './acp-context.mjs'
import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Readable as NodeReadable, Writable as NodeWritable } from 'node:stream'
import { CAPABILITIES } from './offsets.js'

export const WORK_BASE = process.platform === 'win32' ? tmpdir() : '/tmp'
export const workPrefix = root => `tokenworks-antigravity-${createHash('sha256').update(String(root ?? 'default')).digest('hex').slice(0, 8)}-`
export const ISOLATED_APP_DATA_REL = 'tw-session'
export const MAX_LINE_BYTES = 16 * 1024 * 1024
export const MAX_TAP_LINE_BYTES = 64 * 1024
export const TOOL_WAIT_MS = 10 * 60_000
const GRACE_MS = 2_000
const TERMINAL_TOOL_STATUSES = new Set(['completed', 'failed', 'cancelled'])

/** 隔离目录 settings.json 的权限规则（Deny > Ask > Allow，绝不写 deny mcp(*)）。 */
export const ISOLATED_SETTINGS = Object.freeze({
  permissions: Object.freeze({
    deny: Object.freeze([
      'command(*)',
      'read_file(*)',
      'write_file(*)',
      'read_url(*)',
      'execute_url(*)',
      'download_url(*)',
    ]),
    ask: Object.freeze(['mcp(*)']),
  }),
})

/** 启动参数：使用绝对路径 --gemini-dir + 相对路径 --app-data-dir 隔离用户配置，同时保留 OS 钥匙串鉴权。 */
export function acpArgs({ geminiDir, appDataDir = ISOLATED_APP_DATA_REL, logFile } = {}) {
  if (!geminiDir || !isAbsolute(geminiDir)) throw new AcpError('invalid_config', 'geminiDir must be an absolute path')
  if (!appDataDir || isAbsolute(appDataDir) || appDataDir.includes('..') || appDataDir.includes('/') || appDataDir.includes('\\')) {
    throw new AcpError('invalid_config', 'appDataDir must be a single relative directory name')
  }
  return [
    'acp',
    '--disable-telemetry',
    '--gemini-dir', geminiDir,
    '--app-data-dir', appDataDir,
    '--include-default-customizations=false',
    ...(logFile ? ['--log-file', logFile] : []),
  ]
}

/**
 * 最小化子进程环境变量：
 * - 保留 PATH 与 HOME（实测隔离 HOME 会破坏钥匙串登录态，返回 -32000）
 * - 强制设置 AGY_CLI_DISABLE_AUTO_UPDATE=true
 * - 清除可能覆盖凭据或行为的 GEMINI_* / GOOGLE_* / ANTIGRAVITY_* / AGY_* / VERTEX_* 变量
 */
export function childEnvironment(tempDir, parent = process.env) {
  const env = {
    GEMINI_API_KEY: undefined,
    GOOGLE_API_KEY: undefined,
    GOOGLE_APPLICATION_CREDENTIALS: undefined,
    GOOGLE_CLOUD_PROJECT: undefined,
    ANTIGRAVITY_API_KEY: undefined,
    VERTEX_API_KEY: undefined,
  }
  for (const key of Object.keys(parent)) {
    if (/^(GEMINI|GOOGLE|ANTIGRAVITY|AGY|VERTEX)_/i.test(key)) env[key] = undefined
  }
  env.PATH = parent.PATH ?? parent.Path ?? '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'
  if (parent.HOME !== undefined) env.HOME = parent.HOME
  if (parent.USERPROFILE !== undefined) env.USERPROFILE = parent.USERPROFILE
  if (parent.APPDATA !== undefined) env.APPDATA = parent.APPDATA
  if (parent.LOCALAPPDATA !== undefined) env.LOCALAPPDATA = parent.LOCALAPPDATA
  if (parent.SystemRoot !== undefined) env.SystemRoot = parent.SystemRoot
  env.TMPDIR = tempDir
  env.TMP = tempDir
  env.TEMP = tempDir
  env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true'
  return env
}

export class AcpError extends Error {
  constructor(code, detail) {
    super(code)
    this.code = code
    this.detail = detail
  }
}

/**
 * 严格白名单字段投影：只保留结构化元信息，绝不落盘任何 value 正文、参数、文本、路径或 base64。
 */
export function projectFrame(dir, message, rawBytes) {
  if (!message || typeof message !== 'object') {
    return { dir, unparsed: true, bytes: rawBytes }
  }
  const update = message.method === 'session/update' ? message.params?.update : undefined
  const out = {
    dir,
    bytes: rawBytes,
    keys: Object.keys(message).sort(),
  }
  if (message.id !== undefined) out.id = typeof message.id === 'number' || typeof message.id === 'string' ? message.id : String(message.id)
  if (typeof message.method === 'string') out.method = message.method
  if (typeof message.error?.code === 'number') out.errorCode = message.error.code
  if (typeof message.result?.stopReason === 'string') out.stopReason = message.result.stopReason
  if (update && typeof update === 'object') {
    if (typeof update.sessionUpdate === 'string') out.sessionUpdate = update.sessionUpdate
    if (typeof update.toolCallId === 'string') out.toolCallId = update.toolCallId
    if (typeof update.status === 'string') out.status = update.status
    if (typeof update.kind === 'string') out.kind = update.kind
    out.updateKeys = Object.keys(update).sort()
  }
  return out
}

/**
 * 单个 TransformStream 内的按 \n 拆行有界缓冲 + 白名单字段投影旁路。
 * 原始字节流无修改透传，避免双消费者冲突或背压失控。
 */
export function createFrameTapTransform(dir, onFrame, { maxLineBytes = MAX_TAP_LINE_BYTES } = {}) {
  const decoder = new TextDecoder('utf-8')
  let buf = ''
  let overflowed = false

  const emitLine = line => {
    const trimmed = line.trim()
    if (!trimmed) return
    const bytes = Buffer.byteLength(trimmed, 'utf8')
    let parsed
    try { parsed = JSON.parse(trimmed) } catch { parsed = null }
    try { onFrame(projectFrame(dir, parsed, bytes)) } catch { /* tap 观察错误不得影响主链路 */ }
  }

  return new TransformStream({
    transform(chunk, controller) {
      controller.enqueue(chunk)
      const text = decoder.decode(chunk, { stream: true })
      let start = 0
      for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 10) { // '\n'
          const piece = text.slice(start, i)
          if (!overflowed) {
            if (buf.length + piece.length <= maxLineBytes) emitLine(buf + piece)
            else try { onFrame({ dir, truncated: true, bytes: buf.length + piece.length }) } catch {}
          } else {
            try { onFrame({ dir, truncated: true, bytes: maxLineBytes + 1 }) } catch {}
          }
          buf = ''
          overflowed = false
          start = i + 1
        }
      }
      const rest = text.slice(start)
      if (rest.length > 0 && !overflowed) {
        if (buf.length + rest.length > maxLineBytes) {
          buf = ''
          overflowed = true
        } else {
          buf += rest
        }
      }
    },
    flush() {
      const tail = decoder.decode()
      if (!overflowed && (buf.length + tail.length) > 0) {
        if (buf.length + tail.length <= maxLineBytes) emitLine(buf + tail)
        else try { onFrame({ dir, truncated: true, bytes: buf.length + tail.length }) } catch {}
      }
      buf = ''
      overflowed = false
    },
  })
}

/**
 * 与 @agentclientprotocol/sdk 一致的流参数顺序：
 * ndJsonStream(output, input)
 * - output: Web WritableStream（写向 child.stdin）
 * - input:  Web ReadableStream（读自 child.stdout）
 */
export function ndJsonStream(output, input, { maxMessageBytes = MAX_LINE_BYTES } = {}) {
  const encoder = new TextEncoder()
  const writer = output.getWriter()

  const writable = new WritableStream({
    async write(message) {
      const line = `${JSON.stringify(message)}\n`
      await writer.write(encoder.encode(line))
    },
    async close() {
      try { await writer.close() } catch {}
    },
    async abort(reason) {
      try { await writer.abort(reason) } catch {}
    },
  })

  const decoder = new TextDecoder('utf-8')
  const reader = input.getReader()
  let buf = ''
  let bytes = 0

  const readable = new ReadableStream({
    async pull(controller) {
      for (;;) {
        const nl = buf.indexOf('\n')
        if (nl >= 0) {
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 1)
          bytes = Buffer.byteLength(buf, 'utf8')
          if (!line.trim()) continue
          let parsed
          try { parsed = JSON.parse(line) } catch { continue }
          if (parsed && typeof parsed === 'object') {
            controller.enqueue(parsed)
            return
          }
          continue
        }
        const { done, value } = await reader.read()
        if (done) {
          const tail = (buf + decoder.decode()).trim()
          buf = ''
          if (tail) {
            try {
              const parsed = JSON.parse(tail)
              if (parsed && typeof parsed === 'object') controller.enqueue(parsed)
            } catch {}
          }
          controller.close()
          return
        }
        bytes += value.byteLength
        if (bytes > maxMessageBytes) {
          reader.cancel().catch(() => {})
          controller.error(new AcpError('too_large'))
          return
        }
        buf += decoder.decode(value, { stream: true })
      }
    },
    cancel() {
      return reader.cancel().catch(() => {})
    },
  })

  return { writable, readable }
}

/**
 * 运行期隔离探针（fail-closed）：
 * - 校验 params.sessionId === currentSessionId
 * - 校验 toolCallId 为非空字符串
 * - 维护每会话 allowedToolCallIds 状态机（覆盖 tool_call 与 tool_call_update）
 * - 工具白名单完全由本次会话实际下发工具清单同源派生（degraded 模式下为空集）
 */
export function createIsolationProbe({ allowedToolNames = [], serverName = 'tokenworks' } = {}) {
  const offeredSet = new Set(
    (Array.isArray(allowedToolNames) ? allowedToolNames : []).filter(n => typeof n === 'string' && n.length > 0),
  )
  // toolCallId -> { status, toolName }
  const activeCalls = new Map()
  // 通过 session/request_permission 放行的 toolCallId -> toolName
  const permittedCalls = new Map()

  function isToolCallAllowed(update) {
    if (offeredSet.size === 0) return { ok: false, reason: 'no_tools_offered' }
    if (update?.name !== 'call_mcp_tool') return { ok: false, reason: 'non_mcp_tool' }
    const raw = update?.rawInput && typeof update.rawInput === 'object' ? update.rawInput : update?.args
    if (!raw || raw.ServerName !== serverName) return { ok: false, reason: 'foreign_mcp_server' }
    const toolName = raw.ToolName
    if (typeof toolName !== 'string' || !offeredSet.has(toolName)) return { ok: false, reason: 'unoffered_tool' }
    return { ok: true, toolName }
  }

  return {
    resetTurn() {
      activeCalls.clear()
      permittedCalls.clear()
    },
    checkSessionId(expectedSessionId, actualSessionId) {
      if (!expectedSessionId || typeof actualSessionId !== 'string' || actualSessionId !== expectedSessionId) {
        return { ok: false, code: 'foreign_session' }
      }
      return { ok: true }
    },
    checkPermissionRequest(expectedSessionId, params) {
      const sidCheck = this.checkSessionId(expectedSessionId, params?.sessionId)
      if (!sidCheck.ok) return { allow: false, reason: sidCheck.code }
      const verdict = isToolCallAllowed(params?.toolCall)
      if (!verdict.ok) return { allow: false, reason: verdict.reason }
      const id = params?.toolCall?.toolCallId
      if (typeof id === 'string' && id.trim()) permittedCalls.set(id, verdict.toolName)
      return { allow: true, toolName: verdict.toolName }
    },
    checkUpdate(expectedSessionId, params) {
      const sidCheck = this.checkSessionId(expectedSessionId, params?.sessionId)
      if (!sidCheck.ok) return { ok: false, code: 'not_isolated', reason: sidCheck.code }
      const update = params?.update
      if (!update || typeof update !== 'object') return { ok: true }

      if (update.sessionUpdate === 'tool_call') {
        const id = update.toolCallId
        if (typeof id !== 'string' || !id.trim()) return { ok: false, code: 'not_isolated', reason: 'missing_tool_call_id' }
        if (activeCalls.has(id)) return { ok: false, code: 'not_isolated', reason: 'duplicate_tool_call_id' }
        const verdict = isToolCallAllowed(update)
        if (!verdict.ok) return { ok: false, code: 'not_isolated', reason: verdict.reason }
        activeCalls.set(id, { status: update.status ?? 'pending', toolName: verdict.toolName })
        return { ok: true }
      }

      if (update.sessionUpdate === 'tool_call_update') {
        const id = update.toolCallId
        if (typeof id !== 'string' || !id.trim()) return { ok: false, code: 'not_isolated', reason: 'missing_tool_call_id' }
        let existing = activeCalls.get(id)
        if (!existing) {
          const permittedName = permittedCalls.get(id)
          if (!permittedName) return { ok: false, code: 'not_isolated', reason: 'unknown_tool_call_id' }
          existing = { status: 'pending', toolName: permittedName }
          activeCalls.set(id, existing)
        }
        if (TERMINAL_TOOL_STATUSES.has(existing.status)) return { ok: false, code: 'not_isolated', reason: 'post_terminal_update' }
        if (update.name !== undefined || update.rawInput !== undefined) {
          const verdict = isToolCallAllowed(update)
          if (!verdict.ok || verdict.toolName !== existing.toolName) {
            return { ok: false, code: 'not_isolated', reason: 'tool_identity_changed' }
          }
        }
        if (typeof update.status === 'string') existing.status = update.status
        return { ok: true }
      }

      return { ok: true }
    },
    get offeredTools() { return [...offeredSet] },
  }
}

// 恢复凭据仅在本插件实例内流转，调用方不能指定要复用或删除的目录。
const suspended = new WeakMap()
export async function discardResume(handle) {
  const saved = suspended.get(handle)
  if (!saved) return
  suspended.delete(handle)
  await rm(saved.work, { recursive: true, force: true, maxRetries: 10 }).catch(() => {})
}

/**
 * 启动 agy acp 并建立隔离会话。
 * 默认按 CAPABILITIES.isolation === 'degraded' 强制无工具模式（mcpServers: []，allowedTools: []）。
 */
export async function openAcp({
  subprocess,
  cliPath,
  root,
  mcp,
  allowedToolNames = [],
  onUpdate = () => {},
  onSpawn,
  debugFrames = false,
  onFrame = () => {},
  startMs = 25_000,
  requestMs = 30_000,
  promptMs = 120_000,
  deleteOnClose = false,
  resume,
  signal,
}) {
  signal?.throwIfAborted()
  const saved = suspended.get(resume)
  if (resume && (!saved || saved.root !== root || saved.cliPath !== cliPath)) throw new AcpError('resume_unavailable')
  suspended.delete(resume)
  const work = saved?.work ?? await mkdtemp(join(WORK_BASE, workPrefix(root)))
  const cwd = join(work, 'cwd')
  const temp = join(work, 'tmp')
  const geminiDir = join(work, 'gemini')
  const appDataDir = join(geminiDir, ISOLATED_APP_DATA_REL)
  const stop = new AbortController()
  const pending = new Map()
  // 工具白名单与本次会话实际挂载的 MCP 工具清单同源派生（未挂载桥时为空集）
  const probe = createIsolationProbe({
    allowedToolNames: mcp ? allowedToolNames : [],
    serverName: mcp?.name ?? 'tokenworks',
  })

  let child, streamWriter, outPipe, failure, sessionId, earlySessionId, closing
  let configOptions = []
  let agentCapabilities = {}
  let agentInfo = null
  let authMethods = []
  let nextId = 0
  let activePrompt = false

  const fail = error => {
    failure ??= error
    for (const { reject } of pending.values()) reject(failure)
    pending.clear()
    stop.abort()
  }

  const sendRaw = message => {
    if (!streamWriter) return Promise.resolve()
    return streamWriter.write({ jsonrpc: '2.0', ...message }).catch(() => {
      if (!closing) fail(new AcpError('stream_error'))
    })
  }

  const call = (method, params, timeoutMs = requestMs) => new Promise((resolve, reject) => {
    if (failure) return reject(failure)
    const id = ++nextId
    let reqTimer
    const settle = (fn, value) => {
      clearTimeout(reqTimer)
      pending.delete(id)
      fn(value)
    }
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      reqTimer = setTimeout(() => {
        if (pending.has(id)) {
          const code = method === 'session/prompt' ? 'prompt_timeout' : 'request_timeout'
          fail(new AcpError(code, method))
        }
      }, timeoutMs)
      reqTimer.unref?.()
    }
    pending.set(id, {
      method,
      resolve: value => settle(resolve, value),
      reject: error => settle(reject, error),
    })
    void sendRaw({ id, method, params })
  })

  const notify = (method, params) => sendRaw({ method, params })

  function handleMessage(message) {
    // agent -> client request
    if (message.method && message.id !== undefined) {
      if (message.method === 'session/request_permission') {
        const decision = probe.checkPermissionRequest(sessionId, message.params)
        const opts = Array.isArray(message.params?.options) ? message.params.options : []
        const chosen = decision.allow
          ? opts.find(o => o.kind === 'allow_once')
          : opts.find(o => o.kind === 'reject_once') ?? opts.find(o => /^reject/.test(o.kind))
        void sendRaw({
          id: message.id,
          result: { outcome: chosen ? { outcome: 'selected', optionId: chosen.optionId } : { outcome: 'cancelled' } },
        })
        // 非当前会话发来的权限请求属于隔离异常，拒绝后立即 fail-closed 终止会话
        if (!decision.allow && decision.reason === 'foreign_session') {
          fail(new AcpError('not_isolated', 'foreign_session'))
        }
        return
      }
      void sendRaw({ id: message.id, error: { code: -32601, message: 'Method not found' } })
      return
    }

    // response to our request
    if (message.id !== undefined) {
      const waiter = pending.get(message.id)
      if (!waiter) return
      if (message.error) {
        const overflow = waiter.method === 'session/prompt' && contextOverflow(message.error)
        const code = overflow ? 'too_long' : message.error.code === -32000 ? 'not_signed_in' : 'rpc'
        waiter.reject(new AcpError(code, message.error))
      } else {
        waiter.resolve(message.result)
      }
      return
    }

    // agent -> client notification
    if (message.method !== 'session/update') return
    const params = message.params
    if (!params || typeof params !== 'object') return

    // 统一覆盖握手前、会话初始化与正式会话阶段的隔离校验
    const expectedSid = sessionId ?? (typeof params.sessionId === 'string' ? (earlySessionId ??= params.sessionId) : undefined)
    const verdict = probe.checkUpdate(expectedSid, params)
    if (!verdict.ok) return fail(new AcpError(verdict.code, verdict.reason))

    const update = params.update
    if (!update || typeof update !== 'object') return
    if (update.sessionUpdate === 'config_option_update' && Array.isArray(update.configOptions)) {
      configOptions = update.configOptions
      const modeOpt = configOptions.find(row => row?.id === 'mode' || row?.category === 'mode')
      if (sessionId && modeOpt && modeOpt.currentValue !== 'default') {
        return fail(new AcpError('not_isolated', 'mode_changed'))
      }
      return
    }
    // 恢复阶段的历史通知仍需经过隔离探针，但不能拼进新回答。
    if (activePrompt || (!saved && update.sessionUpdate !== 'usage_update')) onUpdate(update)
  }

  /** 单轮取消：发送 session/cancel 通知，保留会话可供后续 prompt 使用。 */
  async function cancel() {
    if (!sessionId || failure) return
    await notify('session/cancel', { sessionId })
  }

  const onAbort = () => {
    if (sessionId && activePrompt && !failure) {
      void notify('session/cancel', { sessionId })
    }
    fail(new AcpError('cancelled'))
  }

  /** 会话销毁：先取消进行中的轮次，再按能力位调用 session/close（与可选 session/delete），然后清理进程树与临时目录。 */
  function close(retain = false) {
    return closing ??= (async () => {
      signal?.removeEventListener('abort', onAbort)
      if (sessionId && !failure) {
        if (activePrompt) await notify('session/cancel', { sessionId })
        const caps = agentCapabilities?.sessionCapabilities ?? {}
        if (caps.close) {
          await Promise.race([
            call('session/close', { sessionId }, 1_000).catch(() => {}),
            new Promise(resolve => setTimeout(resolve, 1_000)),
          ])
        }
        if (deleteOnClose && caps.delete) {
          await Promise.race([
            call('session/delete', { sessionId }, 1_000).catch(() => {}),
            new Promise(resolve => setTimeout(resolve, 1_000)),
          ])
        }
      }
      const reusable = retain && !deleteOnClose && !failure && !activePrompt && sessionId && agentCapabilities.sessionCapabilities?.resume
      fail(new AcpError('closed'))
      if (streamWriter) { try { await streamWriter.close() } catch {} }
      if (outPipe) { await outPipe.catch(() => {}) }
      if (child) {
        child.terminate()
        const exited = await child.waitForExit(AbortSignal.timeout(GRACE_MS * 3)).catch(() => false)
        if (reusable && exited) {
          const handle = {}
          suspended.set(handle, { work, root, cliPath, sessionId })
          return handle
        }
      }
      await rm(work, { recursive: true, force: true, maxRetries: 10 }).catch(() => {})
    })()
  }

  const timer = setTimeout(() => fail(new AcpError('start_timeout')), startMs)
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const settingsPath = join(appDataDir, 'settings.json')
    if (saved) {
      for (const dir of [work, cwd, temp, geminiDir, appDataDir]) {
        const stat = await lstat(dir).catch(() => undefined)
        if (!stat) throw new AcpError('resume_unavailable')
        if (!stat.isDirectory()) throw new AcpError('not_isolated', 'invalid_resume_dir')
      }
      // 重新应用隔离规则，不跟随旧配置的链接。
      await unlink(settingsPath).catch(error => { if (error.code !== 'ENOENT') throw error })
    } else {
      for (const dir of [cwd, temp, appDataDir]) await mkdir(dir, { recursive: true, mode: 0o700 })
    }
    await writeFile(settingsPath, JSON.stringify(ISOLATED_SETTINGS, null, 2), { mode: 0o600, flag: 'wx' })
    await chmod(settingsPath, 0o600)

    if (failure) throw failure
    try {
      child = subprocess.spawn({
        argv: [cliPath, ...acpArgs({ geminiDir, appDataDir: ISOLATED_APP_DATA_REL })],
        cwd,
        graceMs: GRACE_MS,
        signal: stop.signal,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 1024 } },
        env: childEnvironment(temp),
      })
    } catch {
      throw new AcpError('not_installed')
    }
    onSpawn?.(child.done.then(() => {}, () => {}))

    child.stdin.on('error', () => {})
    child.stdout.on('error', () => {})

    // Node streams -> Web streams，并在需要时于单个 TransformStream 内做双向白名单投影 tap
    const stdinWeb = NodeWritable.toWeb(child.stdin)
    const stdoutWeb = NodeReadable.toWeb(child.stdout)

    const inbound = debugFrames
      ? stdoutWeb.pipeThrough(createFrameTapTransform('in', onFrame))
      : stdoutWeb

    let outbound
    if (debugFrames) {
      const outboundTap = createFrameTapTransform('out', onFrame)
      outbound = outboundTap.writable
      outPipe = outboundTap.readable.pipeTo(stdinWeb).catch(() => {})
    } else {
      outbound = stdinWeb
    }

    // 参数顺序：ndJsonStream(output, input)
    const stream = ndJsonStream(outbound, inbound)
    streamWriter = stream.writable.getWriter()

    void (async () => {
      const reader = stream.readable.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) {
            if (!closing) fail(new AcpError('exited'))
            break
          }
          handleMessage(value)
        }
      } catch (err) {
        fail(err instanceof AcpError ? err : new AcpError('stream_error'))
      } finally {
        reader.releaseLock()
      }
    })()

    child.done.then(exit => {
      const text = child.collected?.stderr?.readFrom(0).text ?? ''
      fail(new AcpError(
        exit.exitCode === 41 || /Not logged in|Authentication required/i.test(text)
          ? 'not_signed_in'
          : exit.exitCode === 127
            ? 'not_installed'
            : 'exited',
      ))
    }, () => fail(new AcpError('not_installed')))

    const init = await call('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'tokenworks-antigravity', version: '0.0.0-pilot' },
    })
    if (init?.protocolVersion !== 1) throw new AcpError('protocol_version', init?.protocolVersion)
    agentCapabilities = init.agentCapabilities ?? {}
    agentInfo = init.agentInfo ?? null
    authMethods = Array.isArray(init.authMethods) ? init.authMethods : []

    const params = { cwd, mcpServers: mcp ? [mcp] : [] }
    let session
    if (saved) {
      if (!agentCapabilities.sessionCapabilities?.resume) throw new AcpError('resume_unavailable')
      try {
        session = await call('session/resume', { ...params, sessionId: saved.sessionId })
      } catch (error) {
        if (error.code === 'rpc' && [-32601, -32001].includes(error.detail?.code)) throw new AcpError('resume_unavailable')
        throw error
      }
      if (session?.sessionId !== saved.sessionId) throw new AcpError('not_isolated', 'foreign_session')
    } else {
      session = await call('session/new', params)
    }
    if (typeof session?.sessionId !== 'string' || !session.sessionId) throw new AcpError('invalid_session')
    if (earlySessionId !== undefined && earlySessionId !== session.sessionId) {
      throw new AcpError('not_isolated', 'foreign_session')
    }
    sessionId = session.sessionId
    configOptions = Array.isArray(session.configOptions) ? session.configOptions : []

    // 显式将 mode 设为 default 并读回校验（防止个人账号默认落到 auto 模式）
    const modeRes = await call('session/set_config_option', { sessionId, configId: 'mode', value: 'default' })
    if (Array.isArray(modeRes?.configOptions)) configOptions = modeRes.configOptions
    const modeOpt = configOptions.find(row => row?.id === 'mode' || row?.category === 'mode')
    if (modeOpt?.currentValue !== 'default') {
      throw new AcpError('mode_not_default', modeOpt?.currentValue)
    }

    return {
      sessionId,
      agentInfo,
      agentCapabilities,
      authMethods,
      capabilities: CAPABILITIES,
      get configOptions() { return configOptions },
      get failed() { return failure !== undefined },
      async setConfigOption(configId, value) {
        const res = await call('session/set_config_option', { sessionId, configId, value })
        if (Array.isArray(res?.configOptions)) configOptions = res.configOptions
        return configOptions
      },
      async prompt(blocks) {
        probe.resetTurn()
        const promptBlocks = typeof blocks === 'string' ? [{ type: 'text', text: blocks }] : blocks
        activePrompt = true
        try {
          return await call('session/prompt', { sessionId, prompt: promptBlocks }, promptMs)
        } finally {
          activePrompt = false
        }
      },
      cancel,
      close: () => close(),
      suspend: () => close(true),
    }
  } catch (error) {
    await close()
    throw error
  } finally {
    clearTimeout(timer)
  }
}
