import { contextOverflow } from './acp-context.mjs'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'

export const TOOL_WAIT_MS = 10 * 60_000
const TERMINAL_TOOL_STATUSES = new Set(['completed', 'failed', 'cancelled'])

const readOnly = options => {
  const modes = options?.filter(row => row.category === 'mode')
  return modes?.length === 1 && modes[0].id === 'mode' && modes[0].currentValue === 'read-only'
}

export class PilotError extends Error {}

function deny(options) {
  // Codex 2.18.0 同时把 decline 和 cancel 标为 reject_once。
  const once = options.filter(o => o.kind === 'reject_once')
  const choice = once.find(o => o.optionId === 'decline') ?? once[0]
    ?? options.find(o => o.kind === 'reject_always')
  return { outcome: choice
    ? { outcome: 'selected', optionId: choice.optionId }
    : { outcome: 'cancelled' } }
}

function allowOnce(options) {
  const choice = (Array.isArray(options) ? options : []).find(o => o.kind === 'allow_once')
  return choice
    ? { outcome: { outcome: 'selected', optionId: choice.optionId } }
    : deny(options ?? [])
}

function createMcpProbe({ allowedToolNames = [], serverName = 'tokenworks' } = {}) {
  const offered = new Set(
    (Array.isArray(allowedToolNames) ? allowedToolNames : []).filter(n => typeof n === 'string' && n.length > 0),
  )
  const activeCalls = new Map()
  const permittedCalls = new Map()

  const extractAllowed = obj => {
    if (offered.size === 0 || !obj || typeof obj !== 'object') return null
    const raw = obj.rawInput && typeof obj.rawInput === 'object' ? obj.rawInput : obj.args
    // codex-acp 2.18.0 真实格式：rawInput = { server, tool, arguments }, title = `${server}: ${tool}`, _meta.is_mcp_tool_call = true
    if (raw && raw.server === serverName && typeof raw.tool === 'string' && offered.has(raw.tool)) {
      return raw.tool
    }
    if (raw && raw.ServerName === serverName && typeof raw.ToolName === 'string' && offered.has(raw.ToolName)) {
      return raw.ToolName
    }
    if ((obj._meta?.serverName === serverName || obj.serverName === serverName)) {
      const candidate = obj._meta?.toolName ?? obj.toolName ?? obj.name
      if (typeof candidate === 'string' && offered.has(candidate)) return candidate
    }
    for (const field of [obj.name, obj.title, raw?.tool]) {
      if (typeof field !== 'string') continue
      const prefixed = field.match(new RegExp(`^(?:Tool:\\s*)?(?:mcp__)?${serverName}(?:__|/|:\\s*)(.+)$`))
      if (prefixed && offered.has(prefixed[1].trim())) return prefixed[1].trim()
    }
    return null
  }

  return {
    resetTurn() {
      activeCalls.clear()
      permittedCalls.clear()
    },
    checkPermission(toolCall) {
      const id = toolCall?.toolCallId
      // codex-acp 2.18.0 会先发完整 tool_call，再发仅带 toolCallId 的 correlated permission 请求（需关联已校验通过的 activeCalls）
      if (typeof id === 'string' && id.trim()) {
        const existing = activeCalls.get(id)
        if (existing && !TERMINAL_TOOL_STATUSES.has(existing.status)) return true
      }
      const name = extractAllowed(toolCall)
      if (!name) return false
      if (typeof id === 'string' && id.trim()) permittedCalls.set(id, name)
      return true
    },
    checkToolUpdate(u) {
      if (offered.size === 0) return false
      const id = u?.toolCallId
      if (typeof id !== 'string' || !id.trim()) return false
      if (u.sessionUpdate === 'tool_call') {
        if (activeCalls.has(id)) return false
        const name = extractAllowed(u)
        if (!name) return false
        activeCalls.set(id, { status: u.status ?? 'pending', toolName: name })
        return true
      }
      if (u.sessionUpdate === 'tool_call_update') {
        let existing = activeCalls.get(id)
        if (!existing) {
          const permitted = permittedCalls.get(id)
          if (!permitted) return false
          existing = { status: 'pending', toolName: permitted }
          activeCalls.set(id, existing)
        }
        if (TERMINAL_TOOL_STATUSES.has(existing.status)) return false
        if (typeof u.status === 'string') existing.status = u.status
        return true
      }
      return true
    },
  }
}

export async function run({
  sdk, launch, executable, text, signal, timeoutMs = 120_000, home,
  checkOnly = false, discoverOnly = false, model, reasoningEffort, onUpdate,
}) {
  const { client, methods, ndJsonStream, PROTOCOL_VERSION, RequestError } = sdk
  const session = methods.agent.session
  if (!isAbsolute(executable) || !isAbsolute(home)) throw new PilotError('absolute_path_required')
  if (!checkOnly && !discoverOnly && (!text?.trim() || Buffer.byteLength(text) > 64 * 1024)) throw new PilotError('invalid_question')
  signal?.throwIfAborted()
  await mkdir(home, { recursive: true, mode: 0o700 })
  const cwd = await mkdtemp(join(await realpath(tmpdir()), 'tw-codex-'))
  let child, agent, sessionId, canClose, running = false
  const deadline = AbortSignal.timeout(timeoutMs)
  const abort = signal ? AbortSignal.any([signal, deadline]) : deadline
  const failure = Promise.withResolvers()
  let failed
  failure.promise.catch(() => {})
  const fail = code => {
    failed ??= new PilotError(code)
    failure.reject(failed)
  }
  const cancel = () => fail(deadline.aborted ? 'timeout' : 'cancelled')
  const wait = operation => Promise.race([operation, failure.promise])
  let answer = '', earlySession, authCount, closing = false
  let configOptions = []
  try {
    abort.throwIfAborted()
    child = launch({ executable, cwd, fail,
      env: {
        PATH: [
          dirname(process.execPath),
          ...(process.platform === 'win32'
            ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')]
            : ['/usr/bin', '/bin']),
        ].join(delimiter),
        HOME: cwd, TMPDIR: cwd, CODEX_HOME: home, INITIAL_AGENT_MODE: 'read-only',
        CODEX_CONFIG: JSON.stringify({ sandbox_mode: 'read-only', approval_policy: 'on-request', web_search: 'disabled' }),
      },
    })
    abort.addEventListener('abort', cancel, { once: true })
    const app = client({ name: 'tokenworks-codex' })
      .onRequest(methods.client.session.requestPermission, ({ params }) => {
        if (closing || abort.aborted) return deny([])
        if (!sessionId || sessionId !== params.sessionId) {
          fail('foreign_session')
          return deny([])
        }
        return deny(params.options)
      })
      .onRequest('*', () => { throw RequestError.methodNotFound('unsupported') })
      .onNotification(methods.client.session.update, ({ params }) => {
        const u = params.update
        // session/new 返回前可能已有配置通知，只保存首个会话标识；任何非当前会话更新一律 fail-closed。
        earlySession ??= params.sessionId
        if (params.sessionId !== (sessionId ?? earlySession)) return fail('foreign_session')
        if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') return fail('tool_activity')
        if (u.sessionUpdate === 'config_option_update') {
          if (!readOnly(u.configOptions)) return fail('mode_changed')
          configOptions = u.configOptions ?? configOptions
          return
        }
        if (u.sessionUpdate === 'current_mode_update' && u.currentModeId !== 'read-only') return fail('mode_changed')
        if (!running) return
        if (u.sessionUpdate === 'agent_thought_chunk') {
          if (u.content?.type === 'text' && u.content.text) onUpdate?.(u)
          return
        }
        if (u.sessionUpdate !== 'agent_message_chunk') return
        if (u.content.type !== 'text') return fail('unexpected_content')
        answer += u.content.text
        onUpdate?.(u)
        if (answer.length > 1_000_000) fail('answer_too_large')
      })
    agent = app.connect(ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout))).agent
    const init = await wait(agent.request(methods.agent.initialize, {
      protocolVersion: PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: 'tokenworks-codex', version: '0.1.0' },
    }))
    if (init.protocolVersion !== 1 || init.agentInfo?.name !== '@agentclientprotocol/codex-acp'
      || init.agentInfo.version !== '2.18.0') throw new PilotError('unsupported_adapter')
    authCount = init.authMethods?.length ?? 0
    canClose = Boolean(init.agentCapabilities?.sessionCapabilities?.close)
    const created = await wait(agent.request(session.new, { cwd, mcpServers: [] }))
    sessionId = created.sessionId
    if (earlySession !== undefined && earlySession !== sessionId) throw new PilotError('foreign_session')
    configOptions = Array.isArray(created.configOptions) ? created.configOptions : []
    if (!sessionId || !readOnly(configOptions)) throw new PilotError('read_only_required')
    if (checkOnly) return 'read-only'
    if (discoverOnly) return { configOptions }

    if (model) {
      const modelRes = await wait(agent.request(session.setConfigOption, { sessionId, configId: 'model', value: model }))
      if (Array.isArray(modelRes?.configOptions)) configOptions = modelRes.configOptions
      const cur = configOptions.find(row => row?.id === 'model' || row?.category === 'model')?.currentValue
      if (cur !== undefined && cur !== model) throw new PilotError('model_mismatch')
    }
    if (reasoningEffort !== undefined) {
      const effortOpt = configOptions.find(row => row?.category === 'thought_level' || row?.id === 'thought_level' || row?.id === 'reasoning_effort')
      if (!effortOpt) throw new PilotError('effort_unsupported')
      const effRes = await wait(agent.request(session.setConfigOption, { sessionId, configId: effortOpt.id, value: reasoningEffort }))
      if (Array.isArray(effRes?.configOptions)) configOptions = effRes.configOptions
    }

    abort.throwIfAborted()
    if (failed) throw failed
    running = true
    const result = await wait(agent.request(session.prompt, { sessionId, prompt: [{ type: 'text', text }] }))
    running = false
    if (result.stopReason !== 'end_turn' || !answer.trim()) throw new PilotError('incomplete_answer')
    return answer
  } catch (error) {
    child?.diagnose?.(authCount)
    if (error.code === -32000) throw new PilotError('login_required')
    if (error.code === -32003) throw new PilotError('quota_exhausted')
    if (error instanceof PilotError) throw error
    throw new PilotError('acp_failure')
  } finally {
    closing = true
    abort.removeEventListener('abort', cancel)
    try {
      if (sessionId) {
        const finish = async () => {
          if (running) await agent.notify(session.cancel, { sessionId })
          if (canClose) await agent.request(session.close, { sessionId })
        }
        await Promise.race([finish().catch(() => {}), delay(1000, null, { ref: false })])
      }
    } finally {
      try { if (child) await child.stop() }
      finally { await rm(cwd, { recursive: true, force: true }) }
    }
  }
}

/** 建立可跨工具往返复用的隔离 codex-acp 会话（read-only 沙箱 + 可选本机 127.0.0.1 MCP 工具桥）。 */
export async function openSession({
  sdk, launch, executable, home, mcp, allowedToolNames = [],
  model, reasoningEffort, onUpdate, onQuota, onSpawn, signal, startMs = 30_000,
}) {
  const { client, methods, ndJsonStream, PROTOCOL_VERSION, RequestError } = sdk
  const session = methods.agent.session
  if (!isAbsolute(executable) || !isAbsolute(home)) throw new PilotError('absolute_path_required')
  signal?.throwIfAborted()
  await mkdir(home, { recursive: true, mode: 0o700 })
  const cwd = await mkdtemp(join(await realpath(tmpdir()), 'tw-codex-'))
  const probe = createMcpProbe({ allowedToolNames: mcp ? allowedToolNames : [], serverName: mcp?.name ?? 'tokenworks' })
  let child, agent, sessionId, canClose, running = false, closing = false, earlySession, authCount, configOptions = []
  const failure = Promise.withResolvers()
  let failed
  failure.promise.catch(() => {})
  const fail = code => {
    failed ??= new PilotError(code)
    failure.reject(failed)
  }
  const wait = operation => Promise.race([operation, failure.promise])
  const close = () => close.done ??= (async () => {
    closing = true
    fail('closed')
    try {
      if (sessionId && agent) {
        const finish = async () => {
          if (running) await agent.notify(session.cancel, { sessionId })
          if (canClose) await agent.request(session.close, { sessionId })
        }
        await Promise.race([finish().catch(() => {}), delay(1000, null, { ref: false })])
      }
    } finally {
      try { if (child) await child.stop() }
      finally { await rm(cwd, { recursive: true, force: true }) }
    }
  })()

  const startTimer = AbortSignal.timeout(startMs)
  const startAbort = signal ? AbortSignal.any([signal, startTimer]) : startTimer
  const onStartAbort = () => fail(startTimer.aborted ? 'timeout' : 'cancelled')

  try {
    startAbort.throwIfAborted()
    child = launch({
      executable,
      cwd,
      fail,
      env: {
        PATH: [
          dirname(process.execPath),
          ...(process.platform === 'win32'
            ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')]
            : ['/usr/bin', '/bin']),
        ].join(delimiter),
        HOME: cwd,
        TMPDIR: cwd,
        CODEX_HOME: home,
        INITIAL_AGENT_MODE: 'read-only',
        CODEX_CONFIG: JSON.stringify({ sandbox_mode: 'read-only', approval_policy: 'on-request', web_search: 'disabled' }),
      },
    })
    if (child?.exited) onSpawn?.(child.exited)
    startAbort.addEventListener('abort', onStartAbort, { once: true })

    const app = client({ name: 'tokenworks-codex' })
      .onRequest(methods.client.session.requestPermission, ({ params }) => {
        if (closing) return deny([])
        if (!sessionId || sessionId !== params.sessionId) {
          fail('foreign_session')
          return deny([])
        }
        if (probe.checkPermission(params.toolCall)) return allowOnce(params.options)
        return deny(params.options)
      })
      .onRequest('*', () => { throw RequestError.methodNotFound('unsupported') })
      .onNotification('*', ({ method, params }) => {
        if (method === 'quota/status_update' && params && typeof params === 'object') onQuota?.(params)
      })
      .onNotification(methods.client.session.update, ({ params }) => {
        const u = params.update
        earlySession ??= params.sessionId
        if (params.sessionId !== (sessionId ?? earlySession)) return fail('foreign_session')
        if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
          if (!probe.checkToolUpdate(u)) return fail('tool_activity')
          return
        }
        if (u.sessionUpdate === 'config_option_update') {
          if (!readOnly(u.configOptions)) return fail('mode_changed')
          configOptions = u.configOptions ?? configOptions
          return
        }
        if (u.sessionUpdate === 'current_mode_update' && u.currentModeId !== 'read-only') return fail('mode_changed')
        if (!running) return
        if (u.sessionUpdate === 'usage_update') return onUpdate?.(u)
        if (u.sessionUpdate === 'agent_thought_chunk') {
          if (u.content?.type === 'text' && u.content.text) onUpdate?.(u)
          return
        }
        if (u.sessionUpdate !== 'agent_message_chunk') return
        if (u.content.type !== 'text') return fail('unexpected_content')
        onUpdate?.(u)
      })

    agent = app.connect(ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout))).agent
    const init = await wait(agent.request(methods.agent.initialize, {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: 'tokenworks-codex', version: '0.1.0' },
    }))
    if (init.protocolVersion !== 1 || init.agentInfo?.name !== '@agentclientprotocol/codex-acp'
      || init.agentInfo.version !== '2.18.0') throw new PilotError('unsupported_adapter')
    authCount = init.authMethods?.length ?? 0
    canClose = Boolean(init.agentCapabilities?.sessionCapabilities?.close)

    const created = await wait(agent.request(session.new, { cwd, mcpServers: mcp ? [mcp] : [] }))
    sessionId = created.sessionId
    if (earlySession !== undefined && earlySession !== sessionId) throw new PilotError('foreign_session')
    configOptions = Array.isArray(created.configOptions) ? created.configOptions : []
    if (!sessionId || !readOnly(configOptions)) throw new PilotError('read_only_required')

    if (model) {
      const modelRes = await wait(agent.request(session.setConfigOption, { sessionId, configId: 'model', value: model }))
      if (Array.isArray(modelRes?.configOptions)) configOptions = modelRes.configOptions
      const cur = configOptions.find(row => row?.id === 'model' || row?.category === 'model')?.currentValue
      if (cur !== undefined && cur !== model) throw new PilotError('model_mismatch')
    }
    if (reasoningEffort !== undefined) {
      const effortOpt = configOptions.find(row => row?.category === 'thought_level' || row?.id === 'thought_level' || row?.id === 'reasoning_effort')
      if (!effortOpt) throw new PilotError('effort_unsupported')
      const effRes = await wait(agent.request(session.setConfigOption, { sessionId, configId: effortOpt.id, value: reasoningEffort }))
      if (Array.isArray(effRes?.configOptions)) configOptions = effRes.configOptions
    }

    startAbort.removeEventListener('abort', onStartAbort)
    return {
      sessionId,
      get configOptions() { return configOptions },
      get failed() { return failed !== undefined },
      async prompt(text, { timeoutMs = mcp ? TOOL_WAIT_MS : 120_000 } = {}) {
        if (failed) throw failed
        probe.resetTurn()
        const timer = setTimeout(() => fail('timeout'), timeoutMs)
        timer.unref?.()
        running = true
        try {
          return await wait(agent.request(session.prompt, { sessionId, prompt: [{ type: 'text', text }] }))
        } catch (error) {
          if (contextOverflow(error)) throw new PilotError('too_long')
          if (error?.code === -32003) throw new PilotError('quota_exhausted')
          if (error?.code === -32000) throw new PilotError('login_required')
          throw error
        } finally {
          running = false
          clearTimeout(timer)
        }
      },
      async quota() {
        if (failed) throw failed
        const method = methods.agent?.quota?.status ?? 'quota/status'
        return wait(agent.request(method, {}))
      },
      close,
    }
  } catch (error) {
    startAbort.removeEventListener('abort', onStartAbort)
    child?.diagnose?.(authCount)
    await close()
    if (error?.code === -32000) throw new PilotError('login_required')
    if (error?.code === -32003) throw new PilotError('quota_exhausted')
    if (error instanceof PilotError) throw error
    throw new PilotError('acp_failure')
  }
}

/** 0 model turn 读取账号当前额度（ACP quota/status）。 */
export async function readQuota({ sdk, launch, executable, home, signal, timeoutMs = 20_000 }) {
  const { client, methods, ndJsonStream, PROTOCOL_VERSION, RequestError } = sdk
  if (!isAbsolute(executable) || !isAbsolute(home)) throw new PilotError('absolute_path_required')
  signal?.throwIfAborted()
  await mkdir(home, { recursive: true, mode: 0o700 })
  const cwd = await mkdtemp(join(await realpath(tmpdir()), 'tw-codex-q-'))
  let child, closing = false
  const deadline = AbortSignal.timeout(timeoutMs)
  const abort = signal ? AbortSignal.any([signal, deadline]) : deadline
  const failure = Promise.withResolvers()
  let failed
  failure.promise.catch(() => {})
  const fail = code => {
    failed ??= new PilotError(code)
    failure.reject(failed)
  }
  const onAbort = () => fail(deadline.aborted ? 'timeout' : 'cancelled')
  const wait = op => Promise.race([op, failure.promise])
  try {
    abort.throwIfAborted()
    child = launch({
      executable,
      cwd,
      fail,
      env: {
        PATH: [
          dirname(process.execPath),
          ...(process.platform === 'win32'
            ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')]
            : ['/usr/bin', '/bin']),
        ].join(delimiter),
        HOME: cwd,
        TMPDIR: cwd,
        CODEX_HOME: home,
        INITIAL_AGENT_MODE: 'read-only',
        CODEX_CONFIG: JSON.stringify({ sandbox_mode: 'read-only', approval_policy: 'on-request', web_search: 'disabled' }),
      },
    })
    abort.addEventListener('abort', onAbort, { once: true })
    const app = client({ name: 'tokenworks-codex' })
      .onRequest(methods.client.session.requestPermission, () => deny([]))
      .onRequest('*', () => { throw RequestError.methodNotFound('unsupported') })
      .onNotification('*', () => {})
    const agent = app.connect(ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout))).agent
    const init = await wait(agent.request(methods.agent.initialize, {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: 'tokenworks-codex', version: '0.1.0' },
    }))
    if (init.protocolVersion !== 1 || init.agentInfo?.name !== '@agentclientprotocol/codex-acp'
      || init.agentInfo.version !== '2.18.0') throw new PilotError('unsupported_adapter')
    const method = methods.agent?.quota?.status ?? 'quota/status'
    return await wait(agent.request(method, {}))
  } catch (error) {
    if (error?.code === -32000) throw new PilotError('login_required')
    if (error?.code === -32601) return null
    if (error instanceof PilotError) throw error
    throw new PilotError('acp_failure')
  } finally {
    closing = true
    abort.removeEventListener('abort', onAbort)
    try { if (child) await child.stop() }
    finally { await rm(cwd, { recursive: true, force: true }) }
  }
}
