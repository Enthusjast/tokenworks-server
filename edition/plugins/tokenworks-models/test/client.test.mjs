// 客户端接线的单测：用 ModuleLoader、React 与 ctx 替身加载入库产物，
// 验证学校模型挂到「设置 → 模型」底部、模型下拉框的状态标记，以及生图模型只作展示。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const element = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() })
const react = { createElement: element, Fragment: 'Fragment', useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {}, useSyncExternalStore: (_, get) => get(), default: null }
react.default = react

function load(window = {}) {
  let loaded
  const require = name => {
    if (name === 'react') return react
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return { Button: 'Button', Input: 'Input', Tag: 'Tag', StateDot: 'StateDot' }
    throw new Error(`unexpected require: ${name}`)
  }
  new Function('window', source)({ ...window, __ModuleLoader__: { load: entry => { loaded = entry.factory(require) } } })
  return loaded
}
const text = node => typeof node === 'string' ? node : node && typeof node === 'object' ? (node.children ?? []).map(text).join('') : ''
const snapshot = imageModels => ({ value: { provider: 'ustc-llm', ready: true, issue: null, preferencesError: null, banner: null, models: [], imageModels }, loading: false, error: '' })
const store = value => ({ subscribe: () => () => {}, getSnapshot: () => value })

test('apply：学校模型挂到设置模型页底部，模型下拉框走官方扩展位', async () => {
  globalThis.document = { documentElement: { lang: 'zh-CN' } }
  try {
    const module = load()
    const provided = {}, slots = [], cleanups = []
    const scope = {
      remote: { tokenworksModels: { list: async () => ({ ok: true, value: snapshot([]) }) }, $on: () => () => {} },
      provide: (name, value) => { provided[name] = value }, effect: factory => { const dispose = factory(); if (typeof dispose === 'function') cleanups.push(dispose) }, on: () => {},
      slots: { inject: (name, factory) => slots.push({ name, registration: factory() }), register: (options, Component) => ({ options, Component }) },
    }
    await module.apply({ remote: { $mount: async () => () => {} }, effect: () => {}, inject: (_, callback) => callback(scope) })
    const footer = slots.find(slot => slot.name === 'settings.models.footer')
    assert.equal(footer.registration.options.id, 'tokenworks-school-models')
    assert.ok(footer.registration.options.order > -100, '排在登录卡片之后')
    assert.equal(footer.registration.Component, module.SchoolModels)
    const label = slots.find(slot => slot.name === 'conversation.input.model.label')
    assert.equal(label.registration.Component, module.ModelLabel, '输入框下方的模型下拉框走官方扩展位')
    assert.equal(typeof label.registration.options.inject().store.getSnapshot, 'function', '与设置页共用一个 store')
    assert.equal(provided.organizationModelDetails, undefined, '不再依赖登录卡片的模型详情接口')
    assert.equal(provided.modelPresentation, undefined, 'DSH 0.3 没有调用方，不再提供')
    for (const dispose of cleanups) dispose()
  } finally { delete globalThis.document }
})

test('生图模型：设置页只读列出，没有时不显示', () => {
  globalThis.document = { documentElement: { lang: 'zh-CN' } }
  try {
    const module = load()
    const models = [{ id: 'qwen-image-2.1', name: 'Qwen Image', sizes: ['1024x1024'] }]
    assert.equal(module.ImageModels({ models: [] }), null)
    const section = module.ImageModels({ models })
    assert.match(text(section), /生图模型/)
    assert.match(text(section), /qwen-image-2\.1.*1024×1024/)
    assert.match(text(section), /不能在上方选为对话模型/)
    const json = JSON.stringify(section)
    assert.equal(/"type":"(button|input|Button|Input)"/.test(json), false, '生图模型没有可操作的控件')
    assert.match(text(module.ImageModels({ models: [{ ...models[0], sizes: [] }] })), /由服务决定/)
  } finally { delete globalThis.document }
})

test('前端描述符只有模型本身的 list、setContext；list 的结果带 personal，严格校验', async () => {
  globalThis.document = { documentElement: { lang: 'zh-CN' } }
  try {
    const module = load()
    const mounted = []
    const ctx = { remote: { $mount: async descriptors => { mounted.push(descriptors); return () => {} } }, effect() {}, inject() {}, slots: { inject() {}, register() {} }, provide() {}, get() {}, on() {} }
    await module.apply(ctx)
    const list = mounted[0].descriptors ?? mounted[0]
    // 产物内联了描述符，只改 typert-schemas.js 不够：109 迁移接口、错误上报、换账号、个人模型都不在这里。
    assert.deepEqual(list.map(item => item.method), ['list', 'setContext'], '错误上报、换账号、个人模型已搬到 tokenworks-bootstrap 的 tokenworksAccount')
    const schema = list.find(item => item.method === 'list').result.schema
    const value = { provider: 'ustc-llm', ready: true, personal: true, issue: null, preferencesError: null, banner: null, models: [], imageModels: [] }
    assert.deepEqual(schema.parse(value), value)
    const { personal: _, ...withoutPersonal } = value
    assert.throws(() => schema.parse(withoutPersonal), '宿主端总带 personal')
    assert.throws(() => schema.parse({ ...value, personal: 'yes' }))
  } finally { delete globalThis.document }
})

test('个人模型：设置页底部只留一行学校账号，收起登录卡片，按钮回到登录页并保留已加的模型', async () => {
  globalThis.document = { documentElement: { lang: 'zh-CN' } }
  const events = []
  try {
    const module = load({ dispatchEvent: event => events.push(event.type) })
    let active = true
    const snapshot = () => ({ provider: 'ustc-llm', ready: false, personal: active, issue: null, preferencesError: null, banner: null, models: [], imageModels: [] })
    const remote = { list: async () => ({ ok: true, value: snapshot() }) }
    const account = { setPersonal: async next => { active = next; return { ok: true, value: { available: true, active } } } }
    const json = node => JSON.stringify(node)

    const store = module.createModelStore(remote, () => account)
    await store.refresh()
    assert.equal(store.getSnapshot().personal, true, '是否个人模型随 list() 一起回来，不另调远程接口')
    const section = module.SchoolModels({ store })
    assert.equal(section.type, module.PersonalSchoolRow, '个人模型时整栏换成学校账号一行')
    const row = module.PersonalSchoolRow({ store })
    assert.match(text(row), /学校账号/)
    assert.match(text(row), /未登录/)
    assert.match(text(row), /登录统一身份认证/)
    assert.match(text(row), /你添加的模型和会话都会保留/)
    assert.doesNotMatch(text(row), /登录后查看学校模型/)
    assert.match(json(row), /\[data-dsh-oidc-managed-provider\]\{display:none\}/, '收起 dsh-oidc 的登录卡片')

    await store.leavePersonal()
    assert.equal(active, false, '经 tokenworksAccount 只关掉个人模型')
    assert.equal(store.getSnapshot().personal, false)
    assert.deepEqual(events, ['tokenworks:personal-changed'], '通知账户入口立即重读')
    const school = module.SchoolModels({ store })
    assert.notEqual(school.type, module.PersonalSchoolRow)
    assert.match(text(school), /登录后查看学校模型/)
    assert.match(json(school), /"type":"Button"/)
    await store.refresh()
    assert.equal(store.getSnapshot().personal, false)
  } finally { delete globalThis.document }
})

test('个人模型回退：没有 personal 字段、list 失败都不误判成个人模式；切回学校的服务不在或出错时按钮报错', async () => {
  globalThis.document = { documentElement: { lang: 'zh-CN' } }
  const events = []
  try {
    const module = load({ dispatchEvent: event => events.push(event.type) })
    const school = { provider: 'ustc-llm', ready: false, issue: null, preferencesError: null, banner: null, models: [], imageModels: [] }
    // 宿主端还是旧版（list 不带 personal）：按学校模式显示。
    const legacy = module.createModelStore({ list: async () => ({ ok: true, value: school }) })
    await legacy.refresh()
    assert.equal(legacy.getSnapshot().personal, false)
    // list 失败：显示错误，不变成个人模式。
    const broken = module.createModelStore({ list: async () => ({ ok: false, error: { message: 'down' } }) })
    await broken.refresh()
    assert.equal(broken.getSnapshot().error, 'down')
    assert.equal(broken.getSnapshot().personal, false)

    const personal = { list: async () => ({ ok: true, value: { ...school, personal: true } }) }
    // tokenworksAccount 还没挂上（tokenworks-bootstrap 界面没加载）：按钮报错，状态不变，不发通知。
    const detached = module.createModelStore(personal)
    await detached.refresh()
    await assert.rejects(detached.leavePersonal(), /没能切换到学校登录/)
    assert.equal(detached.getSnapshot().personal, true)
    // 宿主端保存失败。
    const failing = module.createModelStore(personal, () => ({ setPersonal: async () => ({ ok: false, error: { code: 'gateway/internal', message: '无法保存个人模型设置' } }) }))
    await failing.refresh()
    await assert.rejects(failing.leavePersonal(), /无法保存个人模型设置/)
    assert.equal(failing.getSnapshot().personal, true)
    assert.deepEqual(events, [])
  } finally { delete globalThis.document }
})

test('apply：注入 tokenworksAccount 后，设置页的「登录统一身份认证」经它切回学校', async () => {
  globalThis.document = { documentElement: { lang: 'zh-CN' } }
  try {
    const module = load({ dispatchEvent() {} })
    const injected = [], slots = [], calls = [], cleanups = []
    const models = { list: async () => ({ ok: true, value: { provider: 'ustc-llm', ready: true, personal: true, issue: null, preferencesError: null, banner: null, models: [], imageModels: [] } }) }
    const account = { setPersonal: async active => { calls.push(active); return { ok: true, value: { available: true, active } } } }
    // effect 要执行并在最后清理，否则 10 秒一轮的刷新计时器让测试进程不退出。
    const effect = factory => { const dispose = factory(); if (typeof dispose === 'function') cleanups.push(dispose) }
    const scope = remote => ({ remote: { ...remote, $on: () => () => {} }, effect, on() {},
      slots: { inject: (name, factory) => slots.push({ name, registration: factory() }), register: (options, Component) => ({ options, Component }) } })
    await module.apply({ remote: { $mount: async () => () => {} }, effect() {},
      inject: (services, callback) => { injected.push(services); callback(scope(services[0] === 'remote.tokenworksAccount' ? { tokenworksAccount: account } : { tokenworksModels: models })) } })
    assert.deepEqual(injected, [['remote.tokenworksAccount'], ['remote.tokenworksModels']])
    const { store } = slots.find(slot => slot.name === 'settings.models.footer').registration.options.inject()
    await store.refresh()
    await store.leavePersonal()
    assert.deepEqual(calls, [false])
    for (const dispose of cleanups) dispose()
  } finally { delete globalThis.document }
})

test('平台状态：设置卡片显示状态标签，拥塞时提示换模型；没有状态时不显示', () => {
  globalThis.document = { documentElement: { lang: 'zh-CN' } }
  try {
    const module = load()
    const row = (id, status) => ({ id, name: id, description: null, details: null, badge: null, capabilities: { tools: true, reasoning: false, vision: false },
      reasoningEfforts: [], defaultReasoningEffort: null, contextWindow: null, maxOutputTokens: null, minimumContext: null, effectiveContext: null,
      savedContext: null, adjustable: false, overrideApplied: false, status })
    const at = '2026-12-12T06:06:50.000Z'
    const models = [row('busy', { state: 'unhealthy', checkedAt: at }), row('fine', { state: 'healthy', checkedAt: at }),
      row('odd', { state: 'unknown', checkedAt: at }), row('none', null)]
    const card = id => module.ModelRow({ row: models.find(item => item.id === id), draft: '', onEdit() {} })
    assert.match(JSON.stringify(card('busy')), /"data-tokenworks-model-status":"unhealthy"/)
    assert.match(text(card('busy')), /拥塞/)
    assert.match(text(card('busy')), /可换其他模型/)
    assert.match(text(card('fine')), /正常/)
    assert.doesNotMatch(text(card('fine')), /可换其他模型/)
    assert.match(text(card('odd')), /状态未知/)
    assert.doesNotMatch(JSON.stringify(card('none')), /data-tokenworks-model-status/)
  } finally { delete globalThis.document }
})

test('模型下拉框：学校模型行显示正常圆点或拥塞标签，按钮只在拥塞时加告警点，悬停看检测时间', () => {
  globalThis.document = { documentElement: { lang: 'zh-CN' } }
  try {
    const module = load()
    const now = new Date().toISOString()
    const stale = new Date(Date.now() - 16 * 60_000).toISOString()
    const row = (id, status) => ({ id, name: id, status })
    const models = [row('busy', { state: 'unhealthy', checkedAt: now }), row('fine', { state: 'healthy', checkedAt: now }),
      row('odd', { state: 'unknown', checkedAt: now }), row('none', null), row('old', { state: 'unhealthy', checkedAt: stale })]
    const value = { provider: 'ustc-llm', ready: true, issue: null, models, imageModels: [] }
    const school = store({ value, loading: false, error: '', personal: false })
    const label = (id, placement = 'option', options = {}) => module.ModelLabel({ store: options.store ?? school,
      provider: { id: options.provider ?? 'ustc-llm', name: '中国科大 · 大模型公共服务平台' }, model: { id, name: `名字-${id}`, ...options.model }, placement, selected: false })
    const marks = node => JSON.stringify(node)

    // 拥塞：菜单行和根菜单当前值是 warning 色调的「拥塞」标签，名称在前
    for (const placement of ['option', 'menu']) {
      const busy = label('busy', placement)
      assert.equal(busy.props['data-tokenworks-model-status'], 'unhealthy')
      assert.equal(text(busy), '名字-busy拥塞', placement)
      assert.match(marks(busy), /"tone":"warning"/)
      assert.match(busy.props.title, /^名字-busy\n平台状态：拥塞 · 平台检测于 \d\d:\d\d\n大模型公共服务平台检测为拥塞，可换其他模型$/)
    }
    // 输入框按钮：只加一个告警点，不加字，点在名称前
    const trigger = label('busy', 'trigger')
    assert.equal(text(trigger), '名字-busy', '按钮里不加「拥塞」二字，免得挤掉名称和推理档位')
    assert.equal(trigger.children.length, 2)
    assert.equal(trigger.children[0].props.state, 'warning')
    assert.match(trigger.props.title, /平台检测于 \d\d:\d\d/)

    // 正常：菜单行名称后一个 done 圆点，不加字；按钮上什么都不加
    const fine = label('fine')
    assert.equal(text(fine), '名字-fine')
    assert.equal(fine.children.at(-1).props.state, 'done')
    assert.match(fine.props.title, /平台状态：正常 · 平台检测于 \d\d:\d\d$/)
    assert.equal(label('fine', 'trigger'), '名字-fine')

    // 未知、没有状态、超过 15 分钟、其他服务商、个人模型：和官方原样一样只有名称
    for (const id of ['odd', 'none', 'old', 'missing']) assert.equal(label(id), `名字-${id}`, id)
    assert.equal(label('busy', 'option', { provider: 'my-own' }), '名字-busy', '其他服务商不显示')
    assert.equal(label('busy', 'option', { store: store({ value, loading: false, error: '', personal: true }) }), '名字-busy', '个人模型不显示')
    assert.equal(label('busy', 'option', { store: store({ value: null, loading: true, error: '' }) }), '名字-busy', '还没读到模型时不显示')

    // 目录角标照官方位置画回来：按钮里在名称前，菜单里在名称后；文字按界面语言取
    const badge = { badge: { tone: 'info', text: { en: 'New', zh: '新' } } }
    assert.equal(text(label('none', 'option', { model: badge })), '名字-none新')
    assert.equal(text(label('none', 'trigger', { model: badge })), '新名字-none')
    assert.equal(text(label('busy', 'option', { model: badge })), '名字-busy新拥塞', '角标和状态都保留，状态在最后')
    assert.equal(label('none', 'option', { model: badge }).props.title, undefined, '没有状态时不盖掉官方的悬停提示')
  } finally { delete globalThis.document }
})

test('模型下拉框的状态判定：只认正常和拥塞，检测时间超过 15 分钟或无效都不给', () => {
  globalThis.document = { documentElement: { lang: 'zh-CN' } }
  try {
    const { menuStatus } = load()
    const at = Date.parse('2026-12-14T06:00:00Z')
    const state = status => ({ personal: false, value: { provider: 'ustc-llm', models: [{ id: 'm', status }] } })
    const ok = { state: 'unhealthy', checkedAt: '2026-12-14T06:00:00.000Z' }
    assert.deepEqual(menuStatus(state(ok), 'ustc-llm', 'm', at + 15 * 60_000), ok, '刚好 15 分钟仍显示')
    assert.equal(menuStatus(state(ok), 'ustc-llm', 'm', at + 15 * 60_000 + 1), null)
    assert.equal(menuStatus(state({ ...ok, checkedAt: 'not a time' }), 'ustc-llm', 'm', at), null)
    assert.equal(menuStatus(state({ ...ok, state: 'unknown' }), 'ustc-llm', 'm', at), null)
    assert.equal(menuStatus(state(ok), 'ustc-llm', 'other', at), null, '模型 id 精确匹配')
    assert.equal(menuStatus({ ...state(ok), personal: true }, 'ustc-llm', 'm', at), null)
  } finally { delete globalThis.document }
})

test('平台状态随模型行下发，严格校验取值', async () => {
  globalThis.document = { documentElement: { lang: 'zh-CN' } }
  try {
    const module = load()
    const mounted = []
    const ctx = { remote: { $mount: async descriptors => { mounted.push(descriptors); return () => {} } }, effect() {}, inject() {}, slots: { inject() {}, register() {} }, provide() {}, get() {}, on() {} }
    await module.apply(ctx)
    const schema = (mounted[0].descriptors ?? mounted[0]).find(item => item.method === 'list').result.schema
    const base = { id: 'm', name: 'm', description: null, details: null, badge: null, capabilities: { tools: true, reasoning: false, vision: false },
      reasoningEfforts: [], defaultReasoningEffort: null, contextWindow: null, maxOutputTokens: null, minimumContext: null, effectiveContext: null,
      savedContext: null, adjustable: false, overrideApplied: false }
    const doc = status => ({ provider: 'ustc-llm', ready: true, personal: false, issue: null, preferencesError: null, banner: null, imageModels: [], models: [{ ...base, status }] })
    assert.ok(schema.parse(doc(null)))
    assert.ok(schema.parse(doc({ state: 'unhealthy', checkedAt: '2026-12-12T06:06:50.000Z' })))
    assert.throws(() => schema.parse(doc({ state: 'busy', checkedAt: 'x' })))
    assert.throws(() => schema.parse(doc({ state: 'healthy', checkedAt: 'x', error: 'trace' })))
  } finally { delete globalThis.document }
})
