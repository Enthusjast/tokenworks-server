// 登录页检查：Host 打开浏览器时界面只等待；旧底座打不开浏览器时交回登录链接，由用户复制。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const URL_TEXT = 'https://id.example.edu/authorize?state=s'

// useState 依调用顺序：界面语言、profile、state、phase、error、manualURL、copy、installing、
// 个人模型状态（8）、个人模型步骤（9）、个人模型错误（10）、粘贴登录（11）。
function load(states) {
  const setters = []
  const refs = []
  let index = 0
  let refIndex = 0
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
    useState: initial => {
      const i = index++
      // 重渲染不清空记录：一次登录里登录页要重渲染几次，各状态的写入要连着看。
      setters[i] ??= []
      return [i in states ? states[i] : typeof initial === 'function' ? initial() : initial, value => setters[i].push(value)]
    },
    useEffect: () => {},
    // ref 与真实 React 一样跨重渲染保持同一对象（登录流程靠它把弹窗的结果交回 begin）。
    useRef: value => { const i = refIndex++; refs[i] ??= { current: value }; return refs[i] },
  }
  let loaded = null
  const window = { __ModuleLoader__: { load: entry => { loaded = entry.factory(name => { if (name === 'react') return React; throw new Error(name) }) } },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {} }
  new Function('window', source)(window)
  // render：重渲染某个组件；start 用来把子组件的 hook 序号接在父组件之后（弹窗接着登录页的 12）。
  return { SignInGate: loaded.SignInGate, module: loaded, setters, reset: () => { index = 0; refIndex = 0 },
    render: (component, props, next = states, start = 0) => { states = next; index = start; refIndex = start; return component(props) } }
}

function find(node, predicate, found = []) {
  if (!node || typeof node !== 'object') return found
  if (predicate(node)) found.push(node)
  for (const child of node.children ?? []) find(child, predicate, found)
  return found
}
const textOf = node => typeof node === 'string' ? node : (node?.children ?? []).map(textOf).join('')

test.beforeEach(() => { globalThis.document = { documentElement: { lang: 'zh-CN' } } })
test.afterEach(() => { delete globalThis.document })

test('Host 没有交回链接时只显示等待和取消', () => {
  const { SignInGate } = load({ 1: { brand: {} }, 2: 'signed_out', 3: 'waiting' })
  const tree = SignInGate({ accounts: {} })
  assert.match(textOf(tree), /请在浏览器中完成登录/)
  assert.equal(find(tree, node => node.type === 'button' && textOf(node) === '取消').length, 1)
  assert.equal(find(tree, node => node.type === 'input').length, 0)
})

// 安装更新前外壳先停 Host，登录页整页盖上来：这时说明正在安装更新，不报登录服务未就绪，也不给登录按钮。
test('安装更新期间登录页说明正在安装，不显示错误和登录按钮', () => {
  const { SignInGate } = load({ 4: '学校登录服务未就绪，请检查网络后完全退出并重新打开词元工坊。', 7: { version: '0.2.203' } })
  const tree = SignInGate({ accounts: {} })
  assert.match(textOf(tree), /正在安装更新 0\.2\.203/)
  assert.match(textOf(tree), /请不要退出词元工坊/)
  assert.doesNotMatch(textOf(tree), /学校登录服务未就绪|正在准备学校登录/)
  assert.equal(find(tree, node => node.type === 'button').length, 0)
  assert.equal(find(tree, node => node.props?.role === 'alert').length, 0)
  // 没有更新时照旧。
  const idle = load({ 4: '学校登录服务未就绪，请检查网络后完全退出并重新打开词元工坊。' }).SignInGate({ accounts: {} })
  assert.match(textOf(idle), /学校登录服务未就绪/)
  assert.match(textOf(idle), /正在准备学校登录/)
})

// 无头 Runtime（粘贴模式）：begin 返回 redirect + loginID 时，弹窗给出可点击的授权链接和回调地址输入框；
// 提交走同源 POST /oauth/paste，成功后登录页撤下；失败留在弹窗里说明原因；取消则撤掉这次登录。
const PASTE_LOGIN = { mode: 'redirect', loginID: 'paste-1', authorizationURL: URL_TEXT, expiresAt: new Date(Date.now() + 60_000).toISOString() }
const CALLBACK_URL = 'http://127.0.0.1:3088/oauth/callback?code=abc&state=xyz'
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

async function openPasteDialog() {
  const cancelled = []
  const accounts = { begin: async () => ({ ok: true, value: PASTE_LOGIN }), cancelLogin: async id => { cancelled.push(id) } }
  const { SignInGate, setters, render } = load({ 1: { brand: {} }, 2: 'signed_out' })
  const [button] = find(SignInGate({ accounts }), node => node.type === 'button' && typeof node.props.onClick === 'function')
  const pending = button.props.onClick()
  await tick()
  assert.deepEqual(setters[3], ['opening', 'waiting'])
  const [node] = find(render(SignInGate, { accounts }, { 1: { brand: {} }, 2: 'signed_out', 3: 'waiting', 11: setters[11].at(-1) }),
    candidate => typeof candidate.type === 'function' && candidate.props?.login?.loginID === 'paste-1')
  assert.ok(node, '粘贴登录对话框已打开')
  const props = node.props
  // 弹窗自己的状态：输入（12）、提交中（13）、错误（14）。
  return { pending, cancelled, setters, dialog: render(node.type, props, {}, 12), view: (next = {}) => render(node.type, props, { 12: CALLBACK_URL, ...next }, 12) }
}

test('粘贴模式：弹窗给出可点击的授权链接，提交回调地址后登录页撤下', async () => {
  const { pending, cancelled, setters, dialog, view } = await openPasteDialog()
  const [link] = find(dialog, node => node.type === 'a')
  assert.equal(link.props.href, URL_TEXT)
  assert.equal(link.props.target, '_blank')
  const [input] = find(dialog, node => node.type === 'input')
  assert.ok(input, '有粘贴回调地址的输入框')
  const submitOf = tree => find(tree, node => node.type === 'button' && node.props.type === 'submit')[0]
  assert.equal(submitOf(dialog).props.disabled, true, '没粘地址时不能提交')
  input.props.onChange({ currentTarget: { value: CALLBACK_URL } })
  const filled = view()
  assert.equal(submitOf(filled).props.disabled, false)
  const calls = []
  globalThis.fetch = async (url, init) => { calls.push([url, init]); return { ok: true, json: async () => ({ ok: true, status: { state: 'connected' } }) } }
  try {
    await find(filled, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
    await pending
  } finally { delete globalThis.fetch }
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], '/oauth/paste')
  assert.equal(calls[0][1].method, 'POST')
  assert.equal(calls[0][1].credentials, 'same-origin')
  assert.deepEqual(JSON.parse(calls[0][1].body), { loginID: 'paste-1', callbackURL: CALLBACK_URL })
  assert.equal(setters[2].at(-1), 'connected')
  assert.equal(setters[11].at(-1), null, '弹窗已关闭')
  assert.deepEqual(setters[4], [''], '登录过程没有报错')
  assert.deepEqual(cancelled, [], '登录完成后不撤这次登录')
})

test('粘贴模式：提交失败留在弹窗里说明原因，取消则撤掉这次登录', async () => {
  const { pending, cancelled, setters, dialog, view } = await openPasteDialog()
  find(dialog, node => node.type === 'input')[0].props.onChange({ currentTarget: { value: CALLBACK_URL } })
  const filled = view()
  globalThis.fetch = async () => ({ ok: false, json: async () => ({ ok: false, error: { code: 'oidc_callback_invalid', message: '回调地址无效' } }) })
  try { await find(filled, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} }) } finally { delete globalThis.fetch }
  assert.deepEqual(setters[13], [true, false])
  assert.equal(setters[14].at(-1), '回调地址无效')
  const failed = view({ 14: '回调地址无效' })
  const [alert] = find(failed, node => node.props?.role === 'alert')
  assert.equal(textOf(alert), '回调地址无效')
  assert.equal(find(failed, node => node.type === 'form').length, 1, '失败后弹窗仍在')
  assert.notEqual(setters[2].at(-1), 'connected')
  find(failed, node => node.type === 'button' && node.props.type === 'button')[0].props.onClick()
  await pending
  assert.deepEqual(cancelled, ['paste-1'])
  assert.equal(setters[11].at(-1), null, '弹窗已关闭')
  assert.equal(setters[3].at(-1), 'idle')
  assert.notEqual(setters[2].at(-1), 'connected')
})

test('主机打开浏览器后继续等待并完成登录', async () => {
  const { SignInGate, setters } = load({ 1: { brand: {} }, 2: 'signed_out' })
  const accounts = {
    begin: async () => ({ ok: true, value: { mode: 'external', loginID: 'login', expiresAt: new Date(Date.now() + 60_000).toISOString() } }),
    loginStatus: async () => ({ ok: true, value: { state: 'completed' } }),
    cancelLogin: async () => { throw new Error('completed sign-in must not be cancelled') },
  }
  const tree = SignInGate({ accounts })
  const [button] = find(tree, node => node.type === 'button' && typeof node.props.onClick === 'function')
  await button.props.onClick()
  assert.deepEqual(setters[3], ['opening', 'waiting', 'idle'])
  assert.deepEqual(setters[2], ['connected'])
})

test('旧版主机报告浏览器不可用时给出中文说明', async () => {
  const { SignInGate, setters } = load({ 1: { brand: {} }, 2: 'signed_out' })
  const accounts = { begin: async () => ({ ok: false, error: { code: 'oidc_browser_unavailable', message: 'The sign-in browser could not be opened' } }) }
  const tree = SignInGate({ accounts })
  const [button] = find(tree, node => node.type === 'button' && typeof node.props.onClick === 'function')
  await button.props.onClick()
  assert.match(setters[4].at(-1), /^无法打开浏览器登录/)
})

test('浏览器没打开时显示登录链接和复制按钮', async () => {
  const { SignInGate, setters } = load({ 1: { brand: {} }, 2: 'signed_out', 3: 'waiting', 5: URL_TEXT })
  const tree = SignInGate({ accounts: {} })
  const [box] = find(tree, node => node.props['data-tokenworks-manual-login'] === '')
  assert.ok(box)
  assert.match(textOf(box), /浏览器没有自动打开/)
  assert.equal(find(box, node => node.type === 'input')[0].props.value, URL_TEXT)
  const [button] = find(box, node => node.type === 'button')
  assert.equal(textOf(button), '复制登录链接')
  let copied = null
  const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async text => { copied = text } } } })
  try {
    button.props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
  } finally { Object.defineProperty(globalThis, 'navigator', navigator) }
  assert.equal(copied, URL_TEXT)
  assert.deepEqual(setters[6], ['copied'])
})

test('主机交回登录链接时保留登录并继续等待', async () => {
  const { SignInGate, setters } = load({ 1: { brand: {} }, 2: 'signed_out' })
  const accounts = {
    begin: async () => ({ ok: true, value: { mode: 'external', loginID: 'login', expiresAt: new Date(Date.now() + 60_000).toISOString(), browserOpened: false, authorizationURL: URL_TEXT } }),
    loginStatus: async () => ({ ok: true, value: { state: 'completed' } }),
    cancelLogin: async () => { throw new Error('completed sign-in must not be cancelled') },
  }
  const tree = SignInGate({ accounts })
  const [button] = find(tree, node => node.type === 'button' && typeof node.props.onClick === 'function')
  await button.props.onClick()
  assert.deepEqual(setters[5], ['', URL_TEXT, ''])
  assert.deepEqual(setters[3], ['opening', 'waiting', 'idle'])
  assert.deepEqual(setters[2], ['connected'])
})

// 个人模型入口：部署允许时在页脚下方出现，弱化显示；选好后登录页撤下并打开「设置 → 模型」。
const feed = value => ({ get: () => value, set() {}, subscribe: () => () => {}, account: null, openSettings: null })
const personalLink = tree => find(tree, node => node.type === 'button' && 'data-tokenworks-personal' in node.props)

test('没有个人模型状态或部署不允许时不显示入口', () => {
  const { SignInGate } = load({ 1: { brand: {} }, 2: 'signed_out' })
  assert.equal(personalLink(SignInGate({ accounts: {} })).length, 0)
  const closed = load({ 1: { brand: {} }, 2: 'signed_out' }).SignInGate({ accounts: {}, personal: feed({ available: false, active: false }) })
  assert.equal(personalLink(closed).length, 0)
  assert.match(textOf(closed), /登录中国科大统一身份认证/)
})

test('已选个人模型时不拦；状态还没读到时照常拦着，上次是个人模型时先用空白页遮住', () => {
  assert.equal(load({ 1: { brand: {} }, 2: 'signed_out' }).SignInGate({ accounts: {}, personal: feed({ available: true, active: true }) }), null)
  const unknown = load({ 1: { brand: {} }, 2: 'signed_out' }).SignInGate({ accounts: {}, personal: feed(undefined) })
  assert.match(textOf(unknown), /登录中国科大统一身份认证/)
  assert.equal(personalLink(unknown).length, 0, '没读到状态时不给入口')
  globalThis.localStorage = { getItem: key => key === 'tokenworks.personal.active' ? '1' : null }
  try {
    const pending = load({ 1: { brand: {} }, 2: 'signed_out' }).SignInGate({ accounts: {}, personal: feed(undefined) })
    assert.ok('data-tokenworks-personal-pending' in pending.props)
    assert.equal(textOf(pending), '')
    assert.equal(pending.props.style.zIndex, 2147483000, '仍盖住工作界面')
  } finally { delete globalThis.localStorage }
})

test('入口弱化显示在页脚下方，登录进行中不出现', () => {
  const { SignInGate, setters } = load({ 1: { brand: {} }, 2: 'signed_out' })
  const tree = SignInGate({ accounts: {}, personal: feed({ available: true, active: false }) })
  const [link] = personalLink(tree)
  assert.equal(textOf(link), '使用个人模型')
  assert.equal(link.props.style.fontSize, 12)
  assert.equal(link.props.style.background, 'none')
  assert.equal(tree.children.at(-1), link, '排在页脚之后')
  link.props.onClick()
  assert.deepEqual(setters[9], ['confirm'])
  const waiting = load({ 1: { brand: {} }, 2: 'signed_out', 3: 'waiting' }).SignInGate({ accounts: {}, personal: feed({ available: true, active: false }) })
  assert.equal(personalLink(waiting).length, 0)
})

test('确认页说明数据去向，继续后记下选择并打开「设置 → 模型」', async () => {
  const { SignInGate, setters } = load({ 1: { brand: {} }, 2: 'signed_out', 9: 'confirm' })
  const opened = [], put = [], calls = []
  const personal = { ...feed({ available: true, active: false }), set: value => put.push(value), openSettings: id => opened.push(id),
    account: { setPersonal: async active => { calls.push(active); return { ok: true, value: { available: true, active } } } } }
  const tree = SignInGate({ accounts: {}, personal })
  assert.match(textOf(tree), /对话会直接发给你选择的服务商/)
  assert.doesNotMatch(textOf(tree), /登录中国科大统一身份认证/, '确认时不显示登录按钮')
  const [next] = find(tree, node => node.type === 'button' && 'data-tokenworks-personal-continue' in node.props)
  next.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual(calls, [true])
  assert.deepEqual(put, [{ available: true, active: true }])
  assert.deepEqual(setters[9], ['saving', 'idle'])
  assert.deepEqual(opened, ['models'])
})

test('保存失败时留在确认页并提示', async () => {
  const { SignInGate, setters } = load({ 1: { brand: {} }, 2: 'signed_out', 9: 'confirm' })
  const personal = { ...feed({ available: true, active: false }), account: { setPersonal: async () => ({ ok: false, error: { code: 'gateway/internal' } }) } }
  const [next] = find(SignInGate({ accounts: {}, personal }), node => node.type === 'button' && 'data-tokenworks-personal-continue' in node.props)
  next.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual(setters[9], ['saving', 'confirm'])
  assert.deepEqual(setters[10], ['', '设置没有保存，请重试。'])
})

// 样式由 apply() 写进 <style id="tokenworks-ui">：这里取实际写入的文字核对（产物经压缩，引号写法会变，不按源码文字匹配）。
test('DSH 0.3 侧栏底部隐藏 dsh-oidc 账户按钮时连同外层 [data-slot-item] 包装盒一起隐藏', () => {
  const styles = []
  const element = tag => {
    const node = { tag, style: {}, setAttribute() {}, append() {}, remove() {}, addEventListener() {}, removeEventListener() {} }
    if (tag === 'style') styles.push(node)
    return node
  }
  globalThis.document = { documentElement: { lang: 'zh-CN' }, createElement: element, head: { append() {} }, body: { append() {} }, getElementById: () => null,
    addEventListener() {}, removeEventListener() {}, defaultView: { addEventListener() {}, removeEventListener() {} } }
  const { apply } = load({}).module
  const noop = () => {}
  const ctx = { remote: { $mount: () => new Promise(noop) }, provide: noop, effect: noop, inject: noop,
    slots: { inject: noop, register: noop } }
  const timer = setTimeout
  globalThis.setTimeout = () => 0
  try { apply(ctx) } finally { globalThis.setTimeout = timer }
  assert.equal(styles.length, 1)
  assert.equal(styles[0].id, 'tokenworks-ui')
  assert.ok(styles[0].textContent.includes('[data-slot="sidebar.footer.action"] > [data-slot-item]:has(> button[aria-haspopup="menu"]):not(:has(> :not(button[aria-haspopup="menu"])))'))
})
