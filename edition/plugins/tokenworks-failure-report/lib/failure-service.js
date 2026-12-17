// 「提交给学校排查」的宿主端：优先取出问题的那次请求（bootstrap 记在内存里），没有时按会话 ID 和轮次从会话日志取这一轮；
// 先给界面预览（大小、条数），
// 用户确认后经 bootstrap 的 submitFailure()（带登录令牌）发给 ai-bootstrap /failure。
// 同一轮提交过就记住编号，界面显示「已提交」，不重复发。

import { createHash, randomBytes } from 'node:crypto'
import { buildFailureRecord, buildRequestRecord } from './turn-record.js'
import { productVersion } from './product-agent.mjs'

const REQUEST_TIMEOUT_MS = 30_000
const MAX_REMEMBERED = 200
// 预览发出的一次性凭据：绑定会话、轮次和预览内容的摘要。提交必须带上它，界面不能跳过预览直接上传任意一轮。
const TOKEN_TTL_MS = 30 * 60_000
const MAX_TOKENS = 50
const TOKEN = /^[A-Za-z0-9_-]{43}$/
// 摘要不含 time：结束事件缺少时间时它取当前时间，两次生成会不同。
const digestOf = body => createHash('sha256').update(JSON.stringify({ ...body, time: undefined })).digest('hex')

const TEXT = {
  zh: {
    unavailable: '这一轮的记录已不在内存中，重新打开这个会话后再试。',
    notReportable: '这一轮不是模型平台的错误，不需要提交。',
    disabled: '学校暂未开放失败排查。',
    signedOut: '登录已失效，请重新登录后再试。',
    dailyLimit: '今天的提交次数已用完，明天再试。',
    tooLarge: '这一轮的记录太大，无法提交。',
    stale: '要提交的内容和预览时不一致，请关闭后重新打开预览再提交。',
    failed: '提交失败，请稍后重试。',
  },
  en: {
    unavailable: 'This turn is no longer loaded. Reopen the conversation and try again.',
    notReportable: 'This turn did not fail on the model platform; nothing to submit.',
    disabled: 'Failure reports are not enabled by the school yet.',
    signedOut: 'Your sign-in has expired. Sign in again and retry.',
    dailyLimit: 'You have reached today\'s submission limit. Try again tomorrow.',
    tooLarge: 'This turn is too large to submit.',
    stale: 'The content no longer matches the preview. Close this dialog, preview again and resubmit.',
    failed: 'Could not submit. Please try again later.',
  },
}

function parseRequest(request) {
  let value
  try { value = JSON.parse(request) } catch { value = {} }
  const language = value?.language === 'en' ? 'en' : 'zh'
  const sessionId = typeof value?.sessionId === 'string' ? value.sessionId : ''
  const turn = Number.isInteger(value?.turn) && value.turn >= 0 ? value.turn : -1
  const token = typeof value?.token === 'string' && TOKEN.test(value.token) ? value.token : ''
  return { language, sessionId, turn, token }
}

/** 桌面壳设置的「产品/版本」（TOKENWORKS_USER_AGENT_PRODUCT，解析在 edition/shared/product-agent.mjs），取完整版本号；没有时为 0.0.0。 */
export function appVersion(env = process.env) {
  return productVersion(env) ?? '0.0.0'
}

/** 这一轮结束前最近一次请求头里的服务商是不是学校路由；读不出服务商或学校路由名时按是算（旧会话、旧宿主）。 */
export function onSchoolRoute(events, turn, getBootstrap) {
  let route
  try { route = getBootstrap()?.snapshot?.().provider } catch {}
  if (typeof route !== 'string' || !route) return true
  const end = events.findIndex(event => event.type === 'turn/end' && event.data?.turn === turn)
  const upTo = end < 0 ? events : events.slice(0, end + 1)
  const provider = upTo.findLast(event => event.type === 'request/header' && typeof event.data?.header?.config?.provider === 'string')?.data.header.config.provider
  return provider === undefined || provider === route
}

/**
 * @param {{ getSession: (id: string) => any, getBootstrap: () => any, getPlugins?: () => object[], log?: object, env?: object, platform?: string, arch?: string }} deps
 *   getPlugins 用户自装插件清单（见 plugin-list.js），随记录一起提交，预览里能看到。
 */
export function createFailureService({ getSession, getBootstrap, getPlugins = () => [], log = {}, env = process.env, platform = process.platform, arch = process.arch, now = Date.now }) {
  const submitted = new Map(), tokens = new Map()
  let generation = 0
  const key = (sessionId, turn) => `${sessionId}\u0000${turn}`
  const clear = () => {
    generation += 1
    tokens.clear()
    submitted.clear()
  }

  function record(sessionId, turn) {
    const session = sessionId ? getSession(sessionId) : undefined
    if (!session || turn < 0) return { state: 'unavailable' }
    const events = session.snapshotEvents()
    let plugins = []
    try { plugins = getPlugins() } catch (error) { log.warn?.(`tokenworks-failure-report: 读不到插件列表，上报里不带：${error?.name ?? 'Error'}`) }
    const common = { events, sessionId, turn, version: appVersion(env), os: platform, arch: /^[a-z0-9_]{1,16}$/.test(arch) ? arch : 'other', plugins }
    // 优先提交出问题的那次请求；不在内存里（重启过）或不是这一轮的，退回按会话日志整理这一轮。
    let failed = null
    try { failed = getBootstrap()?.failedRequest?.(sessionId) ?? null } catch {}
    const fromRequest = failed?.request ? buildRequestRecord({ ...common, request: failed.request, capturedAt: failed.at }) : null
    // 只收学校模型平台上的失败：这一轮用的是用户自己配置的服务商时不提交（请求那条路本来就只记学校路由）。
    if (!fromRequest && !onSchoolRoute(events, turn, getBootstrap)) return { state: 'not-reportable' }
    const built = fromRequest ?? buildFailureRecord(common)
    return built === null ? { state: 'not-reportable' } : { state: 'ready', built, kind: fromRequest ? 'request' : 'turn' }
  }

  return {
    available: () => typeof getBootstrap()?.submitFailure === 'function',
    clear,

    /**
     * 界面决定要不要显示「提交给学校排查」（审计 2026-11-24 L11）：这一轮用的是用户自己配置的服务商时不显示。
     * 只看路由，不生成记录；会话不在内存里、读不出路由时按是算，与 onSchoolRoute 一致，点开后再由 preview 说明。
     */
    reportable(request) {
      const { sessionId, turn } = parseRequest(request)
      const session = sessionId ? getSession(sessionId) : undefined
      if (!session || turn < 0) return { reportable: true }
      let failed = null
      try { failed = getBootstrap()?.failedRequest?.(sessionId) ?? null } catch {}
      if (failed?.request) return { reportable: true }
      let events
      try { events = session.snapshotEvents() } catch { return { reportable: true } }
      return { reportable: onSchoolRoute(events, turn, getBootstrap) }
    },

    preview(request) {
      const { language, sessionId, turn } = parseRequest(request)
      const text = TEXT[language]
      const id = submitted.get(key(sessionId, turn)) ?? null
      if (typeof getBootstrap()?.submitFailure !== 'function') return { ready: false, submittedId: id, message: text.disabled, bytes: 0, eventCount: 0, truncated: false, content: '', token: null }
      const result = record(sessionId, turn)
      if (result.state !== 'ready') {
        return { ready: false, submittedId: id, message: result.state === 'unavailable' ? text.unavailable : text.notReportable, bytes: 0, eventCount: 0, truncated: false, content: '', token: null }
      }
      const { body, bytes, eventCount } = result.built
      for (const [value, entry] of tokens) if (entry.expires <= now()) tokens.delete(value)
      if (tokens.size >= MAX_TOKENS) tokens.delete(tokens.keys().next().value)
      const token = randomBytes(32).toString('base64url')
      tokens.set(token, { sessionId, turn, digest: digestOf(body), expires: now() + TOKEN_TTL_MS })
      return { ready: true, submittedId: id, message: null, kind: result.kind, bytes, eventCount, truncated: body.truncated, content: JSON.stringify(body, null, 2), token }
    },

    async submit(request) {
      const { language, sessionId, turn, token } = parseRequest(request)
      const text = TEXT[language]
      const done = submitted.get(key(sessionId, turn))
      if (done !== undefined) return { ok: true, id: done, message: null }
      const submit = getBootstrap()?.submitFailure
      if (typeof submit !== 'function') return { ok: false, id: null, message: text.disabled }
      // 凭据只用一次：取出即作废；只有网络或服务端临时失败时放回，用户可以在同一个预览里重试。
      const grant = token ? tokens.get(token) : undefined
      if (grant) tokens.delete(token)
      if (!grant || grant.expires <= now() || grant.sessionId !== sessionId || grant.turn !== turn) return { ok: false, id: null, message: text.stale }
      const result = record(sessionId, turn)
      if (result.state !== 'ready') return { ok: false, id: null, message: result.state === 'unavailable' ? text.unavailable : text.notReportable }
      if (digestOf(result.built.body) !== grant.digest) return { ok: false, id: null, message: text.stale }
      const startedGeneration = generation
      const retry = () => { if (generation === startedGeneration && tokens.size < MAX_TOKENS) tokens.set(token, grant) }
      let response
      try {
        response = await submit(JSON.stringify(result.built.body), { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
      } catch (error) {
        // 只记错误类型，不记正文（含会话内容）。
        log.warn?.(`tokenworks-failure-report: 提交失败：${error?.name ?? 'Error'}`)
        retry()
        return { ok: false, id: null, message: text.failed }
      }
      if (response.status === 201) {
        let id = null
        try { const value = await response.json(); id = typeof value?.id === 'string' && /^[0-9a-f]{1,32}$/.test(value.id) ? value.id : null } catch {}
        if (id === null) { retry(); return { ok: false, id: null, message: text.failed } }
        if (generation === startedGeneration) {
          if (submitted.size >= MAX_REMEMBERED) submitted.delete(submitted.keys().next().value)
          submitted.set(key(sessionId, turn), id)
        }
        return { ok: true, id, message: null }
      }
      log.warn?.(`tokenworks-failure-report: 服务端拒绝，HTTP ${response.status}`)
      if (response.status !== 413) retry()
      let error = ''
      try { error = (await response.json())?.error ?? '' } catch {}
      const message = response.status === 401 ? text.signedOut
        : response.status === 429 && error === 'daily_limit' ? text.dailyLimit
          : response.status === 413 ? text.tooLarge
            : response.status === 404 || response.status === 503 ? text.disabled
              : text.failed
      return { ok: false, id: null, message }
    },
  }
}
