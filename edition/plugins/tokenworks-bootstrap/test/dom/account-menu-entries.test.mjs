// 账户菜单扩展点的单测：用 window/document/ctx 替身加载客户端模块（src/client.ts 的打包产物 lib/client.js），
// 验证注册表行为与 apply() 的接线（provide 注册表、槽位 props 带上注册表）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const source = readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8')

function loadBundle(reactImplementation) {
  let loaded = null
  const requireStub = name => {
    if (name === 'react') {
      return reactImplementation ?? {
        createElement: () => null,
        useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
        useEffect: () => {},
        useRef: value => ({ current: value }),
      }
    }
    throw new Error(`unexpected require: ${name}`)
  }
  const window = { __ModuleLoader__: { load: entry => { loaded = { id: entry.id, module: entry.factory(requireStub) } } } }
  new Function('window', source)(window)
  return loaded
}

function fakeDocument() {
  const element = () => ({
    style: {}, id: '', textContent: '', dataset: {},
    setAttribute() {}, toggleAttribute() {}, append() {}, remove() {},
    addEventListener() {}, removeEventListener() {},
  })
  const documentElement = element()
  documentElement.lang = 'zh-CN'
  return {
    createElement: element,
    head: { append() {} },
    body: { append() {} },
    documentElement,
    addEventListener() {}, removeEventListener() {},
    defaultView: { addEventListener() {}, removeEventListener() {}, navigator: { clipboard: { writeText: async () => {} } } },
  }
}

function fakeCtx() {
  const provided = new Map()
  const slotRegistrations = []
  const injected = []
  const mounted = []
  const ctx = {
    remote: { $mount: async contribution => { mounted.push(contribution); return async () => {} } },
    provide: (key, value) => { provided.set(key, value) },
    effect: factory => { factory() },
    slots: {
      inject: (name, factory) => { slotRegistrations.push({ name, registration: factory() }) },
      register: (options, Component) => ({ options, Component }),
    },
    inject: (services, callback) => {
      injected.push(services)
      // 子作用域的 effect 只登记不执行：轮询要用浏览器的 window，这里不跑。
      callback({ remote: { oidcAccounts: { status: async () => ({ ok: true, value: {} }) }, tokenworksModels: { list: async () => ({ ok: true, value: {} }) },
        tokenworksAccount: { reportingStatus: async () => ({ ok: true, value: { available: true, enabled: true } }) } },
        slots: ctx.slots, effect: () => {} })
    },
  }
  return { ctx, provided, slotRegistrations, injected, mounted }
}

test('产物是 ModuleLoader 包装，导出 apply、inject 与扩展点工厂', () => {
  const loaded = loadBundle()
  assert.ok(loaded !== null)
  assert.equal(loaded.id, '@ustc/tokenworks-bootstrap')
  assert.equal(typeof loaded.module.apply, 'function')
  assert.equal(typeof loaded.module.createAccountMenuEntries, 'function')
  assert.deepEqual(loaded.module.inject, ['slots', 'remote'])
})

test('accountMenuEntries：按注册顺序列出、同 id 替换、注销，每次都通知订阅者', () => {
  const registry = loadBundle().module.createAccountMenuEntries()
  const Component = () => null
  const seen = []
  const unsubscribe = registry.subscribe(() => seen.push(registry.list().map(entry => entry.id)))
  const offB = registry.register({ id: 'b', Component })
  registry.register({ id: 'a', Component })
  assert.deepEqual(registry.list().map(entry => entry.id), ['b', 'a'])
  const Replacement = () => null
  const offReplacement = registry.register({ id: 'b', Component: Replacement })
  assert.deepEqual(registry.list().map(entry => entry.id), ['b', 'a'], '同 id 重复注册按替换处理，位置不变')
  assert.equal(registry.list()[0].Component, Replacement)
  offB()
  assert.equal(registry.list()[0].Component, Replacement, '旧条目的注销函数保留替换后的条目')
  offReplacement()
  assert.deepEqual(registry.list().map(entry => entry.id), ['a'])
  offReplacement()
  assert.deepEqual(seen, [['b'], ['b', 'a'], ['b', 'a'], ['a']], '无效的注销不再通知')
  unsubscribe()
  registry.register({ id: 'c', Component })
  assert.equal(seen.length, 4, '退订后不再收到通知')
  assert.deepEqual(registry.list().map(entry => entry.id), ['a', 'c'])
})

test('accountMenuEntries：形状不合法的条目直接拒绝', () => {
  const registry = loadBundle().module.createAccountMenuEntries()
  assert.throws(() => registry.register(null), TypeError)
  assert.throws(() => registry.register({ Component: () => null }), TypeError)
  assert.throws(() => registry.register({ id: '', Component: () => null }), TypeError)
  assert.throws(() => registry.register({ id: 'x' }), TypeError)
  assert.deepEqual(registry.list(), [])
})

test('apply：provide 账户菜单注册表，账户入口槽位的 props 带上它', () => {
  const { module } = loadBundle()
  const { ctx, provided, slotRegistrations, injected } = fakeCtx()
  globalThis.document = fakeDocument()
  try {
    module.apply(ctx)
  } finally {
    delete globalThis.document
  }
  const registry = provided.get('accountMenuEntries')
  assert.equal(typeof registry?.register, 'function', 'apply 应 provide accountMenuEntries')
  const launcher = slotRegistrations.find(entry => entry.name === 'settings.launcher')
  assert.ok(launcher, 'settings.launcher 槽位应被注册')
  const props = launcher.registration.options.inject()
  assert.ok(props.accounts)
  assert.equal(props.menuEntries, registry, '账户入口组件要拿到同一个注册表')
  assert.equal(typeof props.issues?.subscribe, 'function', '账户入口要拿到取配置问题的订阅源')
  assert.deepEqual(injected, [['remote.tokenworksModels'], ['remote.tokenworksAccount'], ['remote.oidcAccounts']],
    '提示和公告读 tokenworks-models，错误上报、换账号、个人模型读本插件的 tokenworksAccount')
})

test('学校服务尚未响应时保留登录页，不开放无模型的工作界面', () => {
  const { module } = loadBundle(React)
  const { ctx, slotRegistrations } = fakeCtx()
  globalThis.document = fakeDocument()
  try {
    module.apply(ctx)
    // shell.overlay 上还挂着迁移提示页，按 id 取登录页。
    const gate = slotRegistrations.find(entry => entry.name === 'shell.overlay' && entry.registration.options.id === 'tokenworks-sign-in-gate').registration
    const html = renderToStaticMarkup(React.createElement(gate.Component, gate.options.inject()))
    assert.match(html, /role="dialog"/)
    assert.match(html, /欢迎使用词元工坊/)
    assert.match(html, /正在准备学校登录/)
    assert.match(html, /<button[^>]+disabled=""/)
  } finally { delete globalThis.document }
})

test('底部通栏：模型用不了的原因优先于组织公告；只有 Key 停用给平台链接', () => {
  const Fragment = Symbol('Fragment')
  const requireStub = name => {
    if (name !== 'react') throw new Error(`unexpected require: ${name}`)
    return {
      Fragment,
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
      useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
      useEffect: () => {},
      useRef: value => ({ current: value }),
    }
  }
  let loaded
  new Function('window', source)({ __ModuleLoader__: { load: entry => { loaded = entry.factory(requireStub) } } })
  const { ctx, slotRegistrations } = fakeCtx()
  globalThis.document = fakeDocument()
  try {
    loaded.apply(ctx)
    const bottom = slotRegistrations.find(entry => entry.name === 'shell.bottom').registration
    const feed = value => ({ get: () => value, subscribe: () => () => {} })
    const render = (issue, banner) => bottom.Component({ banners: feed(banner), issues: feed(issue) }).children.filter(Boolean)
      .map(strip => strip.type(strip.props))
    const org = { text: '公告', url: null, background: null, color: null }

    assert.deepEqual(render(null, null), [])
    const [enrollment, orgStrip] = render('llm-enrollment', org)
    assert.equal(enrollment.type, 'div', '开通中：平台会自动开通，用户不必去网页')
    assert.equal(enrollment.props['data-tokenworks-issue-banner'], 'llm-enrollment')
    assert.match(enrollment.children[0], /几分钟内自动完成/)
    assert.equal(orgStrip.props['data-tokenworks-banner'], '')

    const [denied] = render('not-admitted', null)
    assert.equal(denied.type, 'div', '不在开放范围：用户在平台上处理不了，不放链接')
    assert.match(denied.children[0], /只对在校师生开放/)

    const [stuck] = render('llm-enrollment-stuck', null)
    assert.equal(stuck.props.href, 'https://llm.ustc.edu.cn', '开通超时：引导到平台登录')
    assert.match(stuck.children[0], /超出预期时间/)

    const [unusable] = render('llm-key-unusable', null)
    assert.equal(unusable.props.href, 'https://llm.ustc.edu.cn')
    assert.equal(unusable.children.some(child => child?.type === 'button'), false, '原因提示不给关')

    // 已登录但模型列表是空的其余情况：每一种都有原因和下一步，不能只剩选择器里的「暂无可用模型」。
    const [pending] = render('llm-key-pending', null)
    assert.equal(pending.type, 'div', '建 Key 中：等着就行，不放链接')
    assert.equal(pending.props['data-tokenworks-issue-banner'], 'llm-key-pending')
    assert.match(pending.children[0], /正在为你创建.*API Key.*自动出现/)
    const [noModels] = render('llm-no-models', null)
    assert.equal(noModels.props.href, 'https://llm.ustc.edu.cn', '没有模型授权：引导到平台')
    assert.match(noModels.children[0], /没有可用模型的授权/)
    const [unavailable] = render('config-unavailable', null)
    assert.equal(unavailable.type, 'div')
    assert.match(unavailable.children[0], /暂时取不到.*模型列表是空的.*自动重试.*iWAN/)
    const [rejected] = render('config-rejected', null)
    assert.match(rejected.children[0], /无法使用.*更新词元工坊/)
    for (const strip of [pending, noModels, unavailable, rejected]) {
      assert.equal(strip.props.role, 'alert')
      assert.equal((strip.children ?? []).some(child => child?.type === 'button'), false, '原因提示不给关')
    }

    // 组织公告跟随皮肤主色、可关闭；关过的同一条不再出现，换了内容重新出现。
    assert.match(orgStrip.props.style.background, /--dsw-alias-state-business-tertiary/)
    const close = orgStrip.children.find(child => child?.type === 'button')
    assert.equal(close.props['aria-label'], '关闭公告')
    const store = new Map()
    globalThis.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }
    render(null, { ...org, background: '#0b4fa0' })[0].children.find(child => child?.type === 'button').props.onClick()
    assert.deepEqual(render(null, org), [], '关闭后不再显示')
    assert.equal(render(null, { ...org, text: '新公告' }).length, 1, '新公告重新出现')
  } finally {
    delete globalThis.document
    delete globalThis.localStorage
  }
})

test('设置 → 通用：错误上报开关，部署关闭上报时不显示', () => {
  const tree = (node, out = []) => { if (node && typeof node === 'object') { out.push(node); for (const child of node.children ?? []) tree(child, out) } return out }
  const load = status => {
    const requireStub = name => name === '@deepseek-ai/dsh-client-ui-primitives' ? { Switch: 'Switch' } : ({
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
      // 初值为 null 的 useState 是开关状态（reportingStatus 的结果），其余（语言、busy、failed）取初值。
      useState: initial => [initial === null ? status : typeof initial === 'function' ? initial() : initial, () => {}],
      useEffect: () => {}, useRef: value => ({ current: value }),
    })
    let loaded
    new Function('window', source)({ __ModuleLoader__: { load: entry => { loaded = entry.factory(requireStub) } } })
    return loaded
  }
  const { ctx, slotRegistrations } = fakeCtx()
  globalThis.document = fakeDocument()
  try {
    const module = load({ available: true, enabled: true })
    module.apply(ctx)
    const row = slotRegistrations.find(entry => entry.name === 'settings.general.item')?.registration
    assert.equal(row?.options.id, 'tokenworks-error-report')
    assert.ok(row.options.inject().account, '开关经本插件的 tokenworksAccount 读写')
    const nodes = tree(module.ErrorReportRow({ account: {} }))
    const input = nodes.find(node => node.type === 'Switch')
    assert.equal(input.props.label, '错误上报')
    assert.equal(input.props.checked, true)
    assert.ok(nodes.some(node => node.children?.some(child => typeof child === 'string' && /学校服务器.*随机生成的安装编号.*登录后与你的账号关联.*不包含对话、文件和路径/.test(child))))
    assert.equal(load({ available: false, enabled: false }).ErrorReportRow({ account: {} }), null)
  } finally {
    delete globalThis.document
  }
})

test('开通中超过半小时改为提示到平台登录并反馈', () => {
  const escalate = loadBundle().module.escalateIssue
  const since = 1_000_000
  assert.equal(escalate('llm-enrollment', since, since + 29 * 60_000), 'llm-enrollment')
  assert.equal(escalate('llm-enrollment', since, since + 30 * 60_000), 'llm-enrollment-stuck')
  assert.equal(escalate('llm-key-unusable', since, since + 60 * 60_000), 'llm-key-unusable')
  assert.equal(escalate(null, null, since), null)
})

test('配置还没到时 5 秒查一轮：原因一出现就显示，不让新用户对着空的模型列表等 30 秒', async () => {
  // 轮询骨架取全局的 setTimeout、document，window 是 ModuleLoader 传进来的那个：换成替身，只记下一轮的间隔。
  const delays = []
  const environment = {
    setTimeout: (_fn, ms) => { delays.push(ms); return delays.length }, clearTimeout: () => {},
    document: { addEventListener: () => {}, removeEventListener: () => {}, visibilityState: 'visible' },
  }
  let loaded
  new Function('window', source)({ addEventListener: () => {}, removeEventListener: () => {}, __ModuleLoader__: { load: entry => { loaded = entry.factory(name => {
    if (name === 'react') return { createElement: () => null }
    throw new Error(`unexpected require: ${name}`)
  }) } } })
  const watch = loaded.watchIssues
  const feed = () => { let value = null; return { get: () => value, set: next => { value = next } } }
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  for (const [key, value] of Object.entries(environment)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  try {
    const run = async snapshot => {
      delays.length = 0
      const issues = feed()
      const stop = watch({ list: async () => ({ ok: true, value: snapshot }) }, issues, feed())
      for (let turn = 0; turn < 20; turn++) await Promise.resolve()
      stop()
      return { delay: delays.at(-1), issue: issues.get() }
    }
    assert.deepEqual(await run({ ready: true, issue: null, banner: null }), { delay: 30_000, issue: null })
    assert.deepEqual(await run({ ready: false, issue: null, banner: null }), { delay: 5_000, issue: null }, '刚登录、配置在路上')
    assert.deepEqual(await run({ ready: false, issue: 'llm-key-pending', banner: null }), { delay: 5_000, issue: 'llm-key-pending' })
    assert.deepEqual(await run({ ready: false, issue: 'config-unavailable', banner: null }), { delay: 5_000, issue: 'config-unavailable' })
  } finally {
    for (const [key, descriptor] of Object.entries(previous)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key] }
  }
})
