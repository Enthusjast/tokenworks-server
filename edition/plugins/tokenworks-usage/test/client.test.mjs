// 客户端产物、扩展点接线、摘要文案与 wire codec 的回归测试。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

function loadBundle(reactOverrides = {}) {
  let loaded = null
  const requireStub = name => {
    if (name === 'react') {
      return {
        createElement: (...args) => ({ args }),
        useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
        useEffect: () => {},
        useCallback: fn => fn,
        useRef: value => ({ current: value }),
        ...reactOverrides,
      }
    }
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return { Button: 'Button' }
    throw new Error(`unexpected require: ${name}`)
  }
  const window = {
    __ModuleLoader__: {
      load: entry => {
        loaded = { id: entry.id, module: entry.factory(requireStub) }
      },
    },
  }
  new Function('window', source)(window)
  return loaded
}

function fakeRegistry() {
  const entries = new Map()
  return {
    entries,
    register(entry) {
      entries.set(entry.id, entry)
      return () => entries.delete(entry.id)
    },
    subscribe() { return () => {} },
    list() { return [...entries.values()] },
  }
}

test('产物是 ModuleLoader 包装，导出 apply、inject 与摘要逻辑', () => {
  const loaded = loadBundle()
  assert.ok(loaded !== null, 'ModuleLoader.load 应被调用')
  assert.equal(loaded.id, '@ustc/tokenworks-usage')
  assert.equal(typeof loaded.module.apply, 'function')
  assert.equal(typeof loaded.module.summaryText, 'function')
  assert.equal(typeof loaded.module.UsageEntry, 'function')
  assert.deepEqual(loaded.module.inject, ['remote'])
})

test('apply：挂载远程描述，并把条目注册进账户菜单扩展点', async () => {
  const { module } = loadBundle()
  let mounted = null
  const disposed = []
  const injected = []
  const events = new Map()
  const registry = fakeRegistry()
  const remote = {
    tokenworksUsage: { snapshot: async () => ({ ok: true, value: {} }) },
    $on: (name, listener) => {
      events.set(name, listener)
      return () => events.delete(name)
    },
  }
  const ctx = {
    remote: {
      $mount: async descriptors => {
        mounted = descriptors
        return () => disposed.push('remote')
      },
    },
    effect: factory => {
      const dispose = factory()
      disposed.push(dispose)
    },
    inject: (services, callback) => {
      injected.push(services)
      const teardown = callback({
        remote, accountMenuEntries: registry, effect: ctx.effect,
        on: (name, listener) => { events.set(name, listener) },
      })
      disposed.push(teardown)
    },
  }
  await module.apply(ctx)

  assert.equal(mounted?.package, '@ustc/tokenworks-usage')
  assert.deepEqual(mounted?.descriptors?.map(d => d.method), ['snapshot', 'resetStatus', 'resetQuota'])
  assert.ok(mounted.descriptors.every(d => d.service === 'tokenworksUsage'))
  // 服务面与扩展点都必须在声明了注入的上下文里取用（cordis 属性访问检查）
  assert.deepEqual(injected, [['remote.tokenworksUsage', 'accountMenuEntries']])

  const entry = registry.entries.get('tokenworks-usage')
  assert.ok(entry, '条目应注册进 accountMenuEntries')
  assert.equal(typeof entry.Component, 'function')
  const { usageRef } = entry.Component().args[1]
  let changes = 0
  const unsubscribe = usageRef.subscribe(() => { changes += 1 })
  for (const event of ['llm/adapters-updated', 'credentials/reference-updated', 'connection/reset']) events.get(event)()
  assert.equal(changes, 3)
  unsubscribe()
  events.get('llm/adapters-updated')()
  assert.equal(changes, 3)

  // 卸载：注销条目并释放服务引用
  for (const dispose of disposed) if (typeof dispose === 'function') dispose()
  assert.equal(registry.entries.size, 0)
  assert.ok(disposed.includes('remote'))
  assert.equal(usageRef.current, null)
})

test('UsageEntry：加载时显示条目，登录配置未就绪时隐藏', () => {
  globalThis.document = { documentElement: { lang: 'zh-CN' } }
  try {
    const { UsageEntry } = loadBundle().module
    const renderedText = node => {
      if (typeof node === 'string') return node
      if (Array.isArray(node)) return node.map(renderedText).join('')
      return node?.args?.slice(2).map(renderedText).join('') ?? ''
    }
    assert.match(renderedText(UsageEntry({ usageRef: { current: {} } })), /剩余用量.*正在获取…/)
    const notReady = loadBundle({
      useState: initial => [initial === null ? { ready: false } : initial, () => {}],
    }).module
    assert.equal(notReady.UsageEntry({ usageRef: { current: {} } }), null)
  } finally {
    delete globalThis.document
  }
})

test('UsageEntry：配置变化后维持最新请求结果', async () => {
  const effects = []
  const updates = []
  const pending = []
  const requests = []
  let changed
  let cleanup
  globalThis.document = { documentElement: { lang: 'en-US' } }
  try {
    const { UsageEntry } = loadBundle({
      useState: initial => [initial, value => { if (value?.ready !== undefined) updates.push(value) }],
      useEffect: effect => { effects.push(effect) },
    }).module
    const usageRef = {
      current: { snapshot: request => {
        requests.push(JSON.parse(request))
        return new Promise(resolve => { pending.push(resolve) })
      } },
      subscribe: listener => { changed = listener; return () => { changed = null } },
    }
    UsageEntry({ usageRef })
    cleanup = effects[0]()
    assert.deepEqual(requests[0], { language: 'en' })
    changed()
    assert.equal(pending.length, 2)
    pending[1]({ ok: true, value: { ready: false } })
    await new Promise(setImmediate)
    pending[0]({ ok: true, value: { ready: true, alias: 'stale' } })
    await new Promise(setImmediate)
    assert.deepEqual(updates, [{ ready: false }])
  } finally {
    cleanup?.()
    delete globalThis.document
  }
  assert.equal(changed, null)
})

test('summaryText：各状态的摘要口径', () => {
  globalThis.document = { documentElement: { lang: 'zh-CN' } }
  try {
    const { summaryText } = loadBundle().module
    const view = windows => ({ ready: true, state: 'ok', windows })
    assert.equal(summaryText({ ready: true, state: 'error', error: '连不上平台', windows: [] }), '获取失败')
    assert.equal(summaryText({ ready: true, state: 'ok', blocked: true, windows: [] }), 'API Key 已停用')
    assert.equal(summaryText({ ready: true, state: 'ok', windows: [] }), '已连接')
    assert.equal(summaryText({ ready: true, state: 'ok', notice: '用量同步中，稍后再看', windows: [] }), '同步中')
    const windows = [
      { duration: '3h', limit: 30, usedKnown: true, remaining: 12.345, windowSpend: 17.655, usedPercent: 58.8, resetAt: null, scope: 'key' },
      { duration: '24h', limit: 100, usedKnown: false, remaining: null, windowSpend: null, usedPercent: null, resetAt: null, scope: 'user' },
    ]
    // 摘要显示已知余额最少的档位。平台没声明货币单位，金额只显示数字。
    assert.equal(summaryText(view(windows)), '3h 12.35')
    // 出错但有旧数据：仍显示数据摘要，错误在展开详情里标注
    assert.equal(summaryText({ ready: true, state: 'error', error: 'x', windows }), '3h 12.35')
    // 用量未知时显示上限。
    assert.equal(summaryText(view([{ duration: '3h', limit: 30, usedKnown: false, remaining: null, resetAt: null, scope: 'key' }])), '3h 上限 30.00')
    // 超支显示为正的超出金额。
    assert.equal(summaryText(view([{ duration: '3h', limit: 30, usedKnown: true, remaining: -5, windowSpend: 35, usedPercent: 116.7, resetAt: null, scope: 'key' }])), '3h 超出 5.00')
  } finally {
    delete globalThis.document
  }
})

test('deadTitle：中英文模板包含金额与约束来源', () => {
  const { deadTitle } = loadBundle().module
  const reach = by => ({ reachable: 30, unreachable: 40, limitedBy: by })
  globalThis.document = { documentElement: { lang: 'zh-CN' } }
  try {
    assert.equal(deadTitle(reach({ duration: '3h' })), '重置前最多可用 30.00（受 3h 档限制）；其余 40.00 重置时作废')
    assert.equal(deadTitle(reach(null)), '重置前最多可用 30.00；其余 40.00 重置时作废')
  } finally {
    delete globalThis.document
  }
  globalThis.document = { documentElement: { lang: 'en-US' } }
  try {
    assert.equal(deadTitle(reach({ duration: '3h' })), 'Up to 30.00 usable before reset (capped by the 3h tier); the other 40.00 expires at reset')
    assert.equal(deadTitle(reach(null)), 'Up to 30.00 usable before reset; the other 40.00 expires at reset')
  } finally {
    delete globalThis.document
  }
})

test('summaryText：同档分列时显示余额较少的行', () => {
  globalThis.document = { documentElement: { lang: 'zh-CN' } }
  try {
    const { summaryText } = loadBundle().module
    // 上限不一致的分列降级；mergeWindows 按上限升序排，Key 档在前，但账户档剩得更少。
    const windows = [
      { duration: '3h', limit: 30, usedKnown: true, remaining: 29, windowSpend: 1, usedPercent: 3.3, resetAt: null, scope: 'key' },
      { duration: '3h', limit: 99, usedKnown: true, remaining: 5, windowSpend: 94, usedPercent: 94.9, resetAt: null, scope: 'user' },
    ]
    assert.equal(summaryText({ ready: true, state: 'ok', windows }), '3h 5.00')
  } finally {
    delete globalThis.document
  }
})

test('details：金额只显示数字，页脚注明平台快照口径', () => {
  const texts = node => {
    if (node === null || node === undefined || typeof node === 'boolean') return []
    if (typeof node === 'string') return [node]
    if (Array.isArray(node)) return node.flatMap(texts)
    return node.args.slice(2).flatMap(texts)
  }
  const view = {
    ready: true, state: 'ok', error: null, notice: null, alias: null, fetchedAt: null, limits: {},
    windows: [{ duration: '3h', limit: 30, usedKnown: true, remaining: 12.345, windowSpend: 17.655, usedPercent: 58.8, resetAt: null, scope: 'key' }],
  }
  const { details } = loadBundle().module
  globalThis.document = { documentElement: { lang: 'zh-CN' } }
  try {
    const lines = texts(details(view))
    // 平台没有声明货币单位：界面只显示数字，不替平台声明货币。
    assert.ok(lines.includes('12.35 / 30.00'), lines.join(' | '))
    // 数字是平台用量快照（约一分钟同步一次），页脚必须写明这个口径。
    assert.ok(lines.includes('金额为平台用量快照（约一分钟同步一次），不是实时计费'))
    assert.ok(lines.every(line => !/[¥$]/.test(line)), '界面不出现货币符号')
  } finally {
    delete globalThis.document
  }
  globalThis.document = { documentElement: { lang: 'en-US' } }
  try {
    assert.ok(texts(details(view)).includes('Amounts are the platform usage snapshot (synced about once a minute), not real-time billing'))
  } finally {
    delete globalThis.document
  }
})

test('wire：产物内联的描述符与 strict codec 校验宿主视图', async () => {
  const { wire } = loadBundle().module
  const [descriptor] = wire.descriptors
  assert.equal(descriptor.id, '@ustc/tokenworks-usage#tokenworksUsage/snapshot')
  assert.equal(descriptor.namespace, 'tokenworksUsage')
  assert.equal(descriptor.result.typeSymbol, '@ustc/tokenworks-usage#UsageSnapshot')
  // 使用客户端内联的严格 schema 核对宿主视图。
  const decode = view => {
    const parsed = descriptor.result.schema.safeParse(view)
    assert.equal(parsed.success, true, parsed.success ? '' : JSON.stringify(parsed.error?.issues))
  }

  const { createUsageService } = await import('../lib/usage-service.js')
  const KEY_INFO = { info: { key_alias: 'ustc-test', spend: 26.1, blocked: null,
    budget_limits: [{ max_budget: 30, budget_duration: '3h', reset_at: '2026-10-04T12:00:00+08:00' }, { max_budget: 70, budget_duration: '12h', reset_at: null }],
    budget_limits_usage: { '3h': { current_spend: 0.3907 } }, rpm_limit: 20, max_parallel_requests: null, tpm_limit: null } }
  const USER_INFO = { user_info: { max_budget: 100, spend: 12.5, budget_duration: '24h', budget_reset_at: '2026-10-04T16:00:00Z' } }
  const json = payload => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
  const absent = () => new Response('nope', { status: 404 })
  const upstream = (key, user) => async url => (String(url).endsWith('/key/info') ? key() : String(url).endsWith('/user/info') ? user() : absent())
  const service = (fetchImpl, info = { routeId: 'ustc-llm', baseURL: 'https://api.llm.ustc.edu.cn' }) => createUsageService({
    getBootstrap: () => ({ gatewayInfo: () => info, resolveCredential: async route => (route === 'ustc-llm' ? { value: 'sk-test' } : undefined) }),
    log: {}, fetchImpl,
  })

  decode(await service(upstream(() => json(KEY_INFO), () => json(USER_INFO))).snapshot('{}'))
  // user/info 缺失：12h 档用量未知、限额无限/未知的组合
  decode(await service(upstream(() => json(KEY_INFO), absent)).snapshot('{}'))
  // 错误视图
  decode(await service(async () => new Response('denied', { status: 401 })).snapshot('{}'))
  // 登录配置未就绪
  decode(await service(async () => { throw new Error('不应发起请求') }, null).snapshot('{}'))
})

test('resetSection：可用时显示按钮，确认前提示剩余次数与即将自动刷新，不可用时说明原因', () => {
  const { module } = loadBundle()
  globalThis.document = { documentElement: { lang: 'zh-CN' } }
  try {
    const texts = node => {
      if (node === null || node === undefined || typeof node === 'boolean') return []
      if (typeof node === 'string') return [node]
      if (Array.isArray(node)) return node.flatMap(texts)
      return node.args.slice(2).flatMap(texts)
    }
    const ui = { confirming: false, resetting: false, message: null, ask() {}, cancel() {}, confirm() {} }
    const status = { visible: true, available: true, reason: null, message: null, remainingToday: 1, remainingWeek: 3, weeklyLimit: 3, nextAvailableAt: null, windowResetAt: null }
    assert.equal(module.resetSection({ ...status, visible: false }, ui), null)
    assert.deepEqual(texts(module.resetSection(status, ui)), ['重置今日额度', '本周还剩 3 次'])

    const soon = new Date(Date.now() + 20 * 60_000).toISOString()
    const asking = texts(module.resetSection({ ...status, windowResetAt: soon }, { ...ui, confirming: true }))
    assert.ok(asking.includes('确认后今日额度恢复，本周还能再重置 2 次。'))
    assert.ok(asking.some(line => line.startsWith('额度将在 ') && line.includes('后自动刷新')))
    assert.ok(asking.includes('确认重置') && asking.includes('取消'))

    const blocked = texts(module.resetSection({ ...status, available: false, reason: 'daily_limit', message: '今天的重置次数已用完', nextAvailableAt: '2026-10-22T00:00:00+08:00' }, { ...ui, message: '今日额度已重置' }))
    assert.equal(blocked[1], '今日额度已重置', 'the result sits below, so it never moves the buttons')
    assert.match(blocked[0], /^重置今日额度 · 今天的重置次数已用完 · \d{2}-\d{2} \d{2}:\d{2} 起可再次重置$/)
  } finally {
    delete globalThis.document
  }
})
