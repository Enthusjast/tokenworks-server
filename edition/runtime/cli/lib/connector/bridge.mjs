// 本机能力桥（HTTP，127.0.0.1:0）：把 Host 的 desktopServices 请求转成对在线桌面端的能力调用。
//
// Host 侧（edition/plugins/dsh-desktop-pet/lib/desktop-services.js）只看两件事：
// 非 2xx 一律当失败、选目录/选配置把非 2xx 当「没有选择框」。所以这里的错误码必须翻成
// 「重试也没用 / 换台设备再来 / 参数不对」三类，不能一律 500。
//
// 不变量：
// 1. 令牌只经 fd 4 交给 Host；没有令牌或有 Origin 的请求一律 403（浏览器页面不能借这条通道）；
// 2. 日志里只有路由与错误码，没有能力参数、结果与凭据；
// 3. 没有桌面在线时，secureStorage 的状态查询必须答 200（Runtime 要据此退回自己的口令框）。
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { ProtocolError } from '../connector-protocol.mjs'
import { redact } from '../redact.mjs'

/** 请求体上限：256 KiB。更大的在读的时候就被拒（413），不会先堆进内存。 */
const MAX_BODY_BYTES = 256 * 1024
/** 调用方标识头上限：1 KiB。 */
const MAX_CALLER_BYTES = 1024
/** 确认框与凭据盒等主人动手的操作：给足十分钟。 */
const LONG_TIMEOUT_MS = 600_000

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** 中枢错误码 → HTTP 状态：换台设备、重连或重试就有可能成功的都是 503。 */
const STATUS_BY_CODE = Object.freeze({
  'connector-unavailable': 503,
  'capability-not-granted': 503,
  'connector-disconnected': 503,
  'device-revoked': 503,
  'connector-stopped': 503,
  'invoke-timeout': 504,
  'invalid-params': 400,
  'not-supported': 501,
})

/** 确认框的种类 → 标题（文案与桌面端 native-confirm 保持一致，调用方不能自拟标题）。 */
const CONFIRM_TITLES = Object.freeze({
  'trust-device': '信任这台手机',
  'open-workspace': '对手机放开工作区',
  'set-channel': '允许手机远程',
  'reset-identity': '重置远程身份',
  'clear-enroll-block': '解除接入暂停',
})
const CONFIRM_FALLBACK_TITLE = '词元工坊需要确认'

/** 通知种类 → 标题（与桌面端 task-notifications 的说法一致）。 */
const ATTENTION_LABELS = Object.freeze({
  question: '需要补充信息',
  approval: '需要授权确认',
  completed: '任务已完成',
  failed: '任务需要处理',
})
const ATTENTION_FALLBACK_TITLE = '词元工坊'
const ATTENTION_FALLBACK_BODY = '点击返回应用查看。'
const MAX_TITLE_CHARS = 200
const MAX_BODY_CHARS = 4000

const attentionIsHuman = item => item.kind === 'question' || item.kind === 'approval'
const attentionCategory = item => (attentionIsHuman(item) ? 'attention' : item.kind)

/**
 * 把 Host 的确认请求（native-confirm 的几种形状）翻成能力参数 { kind, title, detail }。
 * 调用方只能填数据，标题由这里按种类生成。
 */
function confirmParams(body) {
  const kind = body?.kind
  const title = kind === 'set-channel' && body?.channel === 'wechat' ? '改用微信控制' : (CONFIRM_TITLES[kind] ?? CONFIRM_FALLBACK_TITLE)
  const lines = []
  if (typeof body?.name === 'string') lines.push(`设备：${body.name}`)
  if (typeof body?.platform === 'string') lines.push(`平台：${body.platform}`)
  if (typeof body?.code === 'string') lines.push(`核对码：${body.code}`)
  if (typeof body?.title === 'string') lines.push(`工作区：${body.title}`)
  if (typeof body?.path === 'string') lines.push(`路径：${body.path}`)
  if (typeof body?.channel === 'string') lines.push(`通道：${body.channel}`)
  const detail = lines.join('\n').slice(0, MAX_BODY_CHARS)
  return detail.length > 0 ? { kind, title, detail } : { kind, title }
}

/**
 * Host 的通知快照 → 一条桌面通知。
 * 快照每几秒就会重发一遍（Host 靠重发确认送达），所以同一条（key + alert）只弹一次；
 * 已经从快照里消失的条目要忘掉，下次再出现才算新的。
 * @returns {null | {notify: false} | {notify: true, title: string, body: string, silent: boolean, entries: Array<{key: string, alert: number}>}}
 *   null = 这个请求翻不成通知（501）。
 */
function attentionRequest(body, state) {
  if (!isPlainObject(body) || body.action !== 'sync' || !Array.isArray(body.items)) return null
  const preferences = isPlainObject(body.preferences) ? body.preferences : {}
  const instance = typeof body.instance === 'string' ? body.instance : ''
  if (state.instance !== instance) { state.instance = instance; state.notified.clear() }

  const present = new Set()
  const fresh = []
  for (const item of body.items) {
    if (!isPlainObject(item) || typeof item.key !== 'string' || item.key.length === 0) return null
    present.add(item.key)
    const alert = Number.isSafeInteger(item.alert) && item.alert >= 1 ? item.alert : 1
    if (state.notified.get(item.key) === alert) continue
    if (item.kind === 'plugin') {
      if (typeof item.label !== 'string' || item.label.length === 0) return null
      fresh.push({ key: item.key, alert, label: item.label, preview: typeof item.preview === 'string' ? item.preview : '', priority: 2 })
      continue
    }
    if (!Object.hasOwn(ATTENTION_LABELS, item.kind)) return null
    // 主人关掉的类别不弹，也不留到下次。
    if (preferences[attentionCategory(item)] === false) { state.notified.set(item.key, alert); continue }
    fresh.push({
      key: item.key,
      alert,
      label: ATTENTION_LABELS[item.kind],
      preview: typeof item.title === 'string' ? item.title : '',
      priority: attentionIsHuman(item) ? 3 : (item.kind === 'failed' ? 1 : 0),
    })
  }
  for (const key of [...state.notified.keys()]) if (!present.has(key)) state.notified.delete(key)
  if (preferences.enabled === false || fresh.length === 0) return { notify: false }

  fresh.sort((left, right) => right.priority - left.priority)
  const chosen = fresh[0]
  const title = fresh.length > 1 ? `${fresh.length} 项工作有新进展` : (chosen.label || ATTENTION_FALLBACK_TITLE)
  const detail = chosen.preview || ATTENTION_FALLBACK_BODY
  return {
    notify: true,
    title: title.slice(0, MAX_TITLE_CHARS),
    body: detail.slice(0, MAX_BODY_CHARS),
    silent: preferences.sound !== true,
    entries: fresh.map(entry => ({ key: entry.key, alert: entry.alert })),
  }
}

function statusOf(error) {
  if (error instanceof ProtocolError) return 400
  const code = typeof error?.code === 'string' ? error.code : ''
  return STATUS_BY_CODE[code] ?? 500
}

function errorBody(error) {
  return {
    error: {
      code: typeof error?.code === 'string' && error.code.length > 0 ? error.code : 'failed',
      message: typeof error?.message === 'string' && error.message.length > 0 ? error.message : '桌面能力调用失败',
      retryable: error?.retryable === true,
    },
  }
}

/** 读 JSON 请求体：超上限立刻拒（413），不把剩下的字节收进内存。 */
async function readJsonBody(req) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > MAX_BODY_BYTES) { const error = new Error('请求体太大'); error.code = 'too-large'; throw error }
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  try { return JSON.parse(text) }
  catch { const error = new Error('请求体不是合法 JSON'); error.code = 'invalid-params'; throw error }
}

/** 调用方标识：只认 sessionId / runId 两个字符串键，别的形状一律忽略（caller 保持 null）。 */
function callerOf(req) {
  const raw = req.headers['x-tokenworks-caller']
  if (typeof raw !== 'string' || raw.length === 0 || Buffer.byteLength(raw, 'utf8') > MAX_CALLER_BYTES) return null
  let parsed
  try { parsed = JSON.parse(raw) } catch { return null }
  if (!isPlainObject(parsed)) return null
  const caller = {}
  for (const key of ['sessionId', 'runId']) {
    const value = parsed[key]
    if (value === undefined) continue
    if (typeof value !== 'string') return null
    caller[key] = value
  }
  return caller
}

/**
 * @param {{hub: object, config: object, now?: () => number, log?: (line: string) => void}} options
 * @returns {Promise<{baseURL: string, token: string, close: () => Promise<void>}>}
 */
export async function createBridgeServer({ hub, config = {}, now = () => Date.now(), log = () => {} }) {
  const token = randomBytes(32).toString('hex')
  const credential = Buffer.from(`Bearer ${token}`, 'utf8')
  const secureStorageAllowed = config.allowSecureStorage === true
  const attention = { instance: null, notified: new Map() }
  const note = message => log(redact(String(message)))

  const routes = {
    '/v1/login/open': async (body, caller) => {
      await hub.invoke('openExternal', { url: body?.url }, { caller })
      return {}
    },
    '/v1/directory/pick': async (body, caller) => {
      const result = await hub.invoke('pickDirectory', {}, { caller })
      return { path: result?.path ?? null }
    },
    '/v1/configuration/pick': async (body, caller) => {
      const result = await hub.invoke('pickDirectory', { title: '选择词元工坊配置' }, { caller })
      return { path: result?.path ?? null }
    },
    '/v1/confirm': async (body, caller) => {
      const result = await hub.invoke('confirm', confirmParams(body), { caller, timeoutMs: LONG_TIMEOUT_MS })
      return { confirmed: result?.confirmed === true }
    },
    // 没有桌面在线、或服务端压根没开这个能力：答 200，Host 据此退回自己的口令框。
    '/v1/secure-storage/status': async (body, caller) => {
      if (!secureStorageAllowed) return { available: false, backend: 'none' }
      try {
        const result = await hub.invoke('secureStorage', { op: 'status' }, { caller })
        return { available: result?.available === true, backend: typeof result?.backend === 'string' ? result.backend : 'unknown' }
      } catch (error) {
        if (error?.code === 'connector-unavailable' || error?.code === 'capability-not-granted') return { available: false, backend: 'none' }
        throw error
      }
    },
    '/v1/secure-storage/encrypt': async (body, caller) => {
      const result = await hub.invoke('secureStorage', { op: 'encrypt', data: body?.data }, { caller, timeoutMs: LONG_TIMEOUT_MS })
      return { data: result?.data }
    },
    '/v1/secure-storage/decrypt': async (body, caller) => {
      const result = await hub.invoke('secureStorage', { op: 'decrypt', data: body?.data }, { caller, timeoutMs: LONG_TIMEOUT_MS })
      return { data: result?.data }
    },
    '/v1/extensions/attention': async (body, caller) => {
      const mapped = attentionRequest(body, attention)
      if (mapped === null) { const error = new Error('这个通知请求翻不成桌面通知'); error.code = 'not-supported'; throw error }
      if (!mapped.notify) return {}
      await hub.invoke('notifications', { title: mapped.title, body: mapped.body, silent: mapped.silent }, { caller })
      // 送达之后才记账：没送出去的通知下次同步还要再试。
      for (const entry of mapped.entries) attention.notified.set(entry.key, entry.alert)
      return {}
    },
    '/v1/extensions/pet': async () => ({ supported: false }),
    '/v1/status': async () => ({ available: hub.connected().length > 0, devices: hub.connected().length }),
  }

  const reply = (res, status, value) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(value))
  }

  async function handle(req, res) {
    // 浏览器页面不能借这条通道：有 Origin 一律拒。
    if (req.headers.origin !== undefined) { reply(res, 403, { error: { code: 'forbidden', message: '不接受带 Origin 的请求' } }); return }
    const supplied = Buffer.from(req.headers.authorization ?? '', 'utf8')
    if (supplied.length !== credential.length || !timingSafeEqual(supplied, credential)) {
      reply(res, 403, { error: { code: 'forbidden', message: '桥令牌不对' } })
      return
    }
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname
    const route = Object.hasOwn(routes, pathname) ? routes[pathname] : null
    if (route === null) { reply(res, 404, { error: { code: 'not-found', message: '没有这个接口' } }); return }
    if (req.method !== 'POST') { res.setHeader('allow', 'POST'); reply(res, 405, { error: { code: 'method-not-allowed', message: '只接受 POST' } }); return }
    if (req.headers['content-type']?.split(';', 1)[0].trim() !== 'application/json') {
      reply(res, 415, { error: { code: 'unsupported-media-type', message: '请求体必须是 JSON' } })
      return
    }
    let body
    try { body = await readJsonBody(req) }
    catch (error) {
      if (error?.code === 'too-large') { reply(res, 413, { error: { code: 'too-large', message: '请求体超过 256 KiB' } }); return }
      reply(res, 400, errorBody(error))
      return
    }
    try {
      reply(res, 200, await route(body, callerOf(req)))
    } catch (error) {
      const status = statusOf(error)
      note(`桥 ${pathname} 失败（${status} ${typeof error?.code === 'string' ? error.code : 'failed'}）`)
      if (!res.destroyed && !res.writableEnded) reply(res, status, errorBody(error))
    }
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(error => {
      note(`桥请求处理失败：${error?.message ?? error}`)
      if (!res.destroyed && !res.writableEnded) reply(res, 500, errorBody(error))
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() })
  })
  const baseURL = `http://127.0.0.1:${server.address().port}`

  return {
    baseURL,
    token,
    close: () => new Promise(resolve => {
      server.close(() => resolve())
      server.closeAllConnections?.()
    }),
  }
}
