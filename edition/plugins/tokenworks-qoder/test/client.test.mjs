// 页面测试：用最小的 React 替身画出每种状态，核对文字、按钮和点击效果。真实外观在开发应用里核对。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

let client
const hooks = {}
const any = new Proxy(() => any, { get: () => any })
const h = (type, props, ...children) => typeof type === 'function' ? type({ ...props, children }) : { type, props: props ?? {}, children: children.flat() }
globalThis.window = { __ModuleLoader__: { load: ({ id, factory }) => { client = { id, ...factory(name => ({
  react: { createElement: h, useState: () => [hooks.value, value => { if (!hooks.freeze) hooks.value = value }], useEffect: run => { hooks.stop = run() } },
  zod: { z: any },
  '@deepseek-ai/dsh-client-ui-primitives': { Button: props => ({ type: 'button', props, children: props.children }), Switch: props => ({ type: 'switch', props, children: [] }), StateDot: ({ state }) => ({ type: 'dot', props: { state }, children: [] }) },
})[name]) } } } }
await import('../lib/client.js')

const walk = (node, found = []) => { if (node && typeof node === 'object') { found.push(node); node.children.forEach(child => walk(child, found)) } return found }
const draw = (now, more = {}) => {
  const clicked = [], actions = Object.fromEntries(['signIn', 'signInWithTerminal', 'turnOff', 'check', 'copy', 'refreshQuota', 'refreshModels', 'agree', 'decline', 'installCli', 'cancelInstall', 'removeCli'].map(name => [name, () => clicked.push(name)]))
  actions.setModel = (...values) => clicked.push(values)
  actions.setContext = (...values) => clicked.push(['context', ...values])
  const nodes = walk(client.QoderView({ t: key => { assert.ok(client.texts.en[key], key); return key }, now, actions, ...more }))
  return { nodes, clicked, buttons: nodes.filter(node => node.type === 'button'), words: nodes.flatMap(node => node.children).filter(child => typeof child === 'string') }
}

for (const [name, now, words, buttons, clicks] of [
  ['off', { state: 'off', incomplete: false, terminal: true }, ['offTitle', 'offText', 'noticeTitle', 'noticeSent', 'noticeShared', 'noticeNever', 'noticeTerms', 'terms'], ['signIn'], ['signIn']],
  ['sign-in not finished', { state: 'off', incomplete: true, terminal: true }, ['incompleteText'], ['signIn', 'useTerminal'], ['signIn', 'signInWithTerminal']],
  ['CLI missing', { state: 'missing', signedIn: false }, ['missingTitle', 'install'], ['check'], ['check']],
  ['CLI missing after sign-in', { state: 'missing', signedIn: true }, ['missingTitle', 'turnOffHint'], ['check', 'turnOff'], ['check', 'turnOff']],
  ['CLI missing, can be installed', { state: 'missing', signedIn: false, install: { version: '1.2.6', size: 85e6 } }, ['installTitle', 'installText', 'installSource', 'installManual', 'terms'], ['installCli', 'check'], ['installCli', 'check']],
  ['install failed', { state: 'missing', signedIn: false, install: { version: '1.2.6', size: 85e6, failed: 'damaged' } }, ['installDamaged', 'installManual'], ['installRetry', 'check'], ['installCli', 'check']],
  ['downloading', { state: 'missing', signedIn: false, install: { version: '1.2.6', size: 85e6, stage: 'downloading', percent: 40 } }, ['downloadingTitle', 'downloadingText'], ['cancelInstall'], ['cancelInstall']],
  ['unpacking', { state: 'missing', signedIn: false, install: { version: '1.2.6', size: 85e6, stage: 'unpacking', percent: 100 } }, ['unpackingTitle', 'unpackingText'], ['cancelInstall'], ['cancelInstall']],
  ['off, with the CLI TokenWorks installed', { state: 'off', incomplete: false, terminal: true, ownCli: true }, ['offTitle'], ['signIn', 'removeCli'], ['signIn', 'removeCli']],
  ['expired, with an old CLI and no package for this system', { state: 'expired', incomplete: false, outdated: { version: '1.1.113', tested: '1.2.6' } }, ['expiredTitle', 'outdatedTitle', 'outdatedManual', 'install', 'noticeTitle'], ['signInAgain', 'turnOff'], ['signIn', 'turnOff']],
  ['signing in with the browser', { state: 'signing', via: 'browser', link: true, terminal: true }, ['signingTitle', 'browserText'], ['browserAgain', 'useTerminal', 'cancel'], ['signIn', 'signInWithTerminal', 'turnOff']],
  ['browser has no link yet', { state: 'signing', via: 'browser', link: false, terminal: true }, ['browserText'], ['useTerminal', 'cancel'], ['signInWithTerminal', 'turnOff']],
  ['signing in with the terminal', { state: 'signing', via: 'terminal', fellBack: false }, ['signingTitle', 'signingText'], ['openAgain', 'cancel'], ['signInWithTerminal', 'turnOff']],
  ['fell back to the terminal', { state: 'signing', via: 'terminal', fellBack: true }, ['fellBackText'], ['openAgain', 'cancel'], ['signInWithTerminal', 'turnOff']],
  ['signing in with a command', { state: 'signing', via: 'terminal', command: "sh '/x'" }, ['commandText', "sh '/x'"], ['copy', 'newCommand', 'cancel'], ['copy', 'signInWithTerminal', 'turnOff']],
  ['on', { state: 'on', running: false }, ['onTitle', 'onText', 'turnOffHint', 'noModels'], ['reading', 'refreshModels', 'turnOff'], ['refreshQuota', 'refreshModels', 'turnOff']],
  ['answering', { state: 'on', running: true }, ['runningTitle'], ['reading', 'refreshModels', 'turnOff'], ['refreshQuota', 'refreshModels', 'turnOff']],
  ['expired', { state: 'expired', incomplete: false, terminal: true }, ['expiredTitle', 'expiredText', 'noticeTitle', 'noticeSent', 'noticeShared', 'noticeNever', 'noticeTerms', 'terms'], ['signInAgain', 'turnOff'], ['signIn', 'turnOff']],
  ['Windows, sign-in not finished', { state: 'off', incomplete: true, terminal: false }, ['incompleteText'], ['signIn'], ['signIn']],
  ['Windows, signing in', { state: 'signing', via: 'browser', link: true, terminal: false }, ['browserText'], ['browserAgain', 'cancel'], ['signIn', 'turnOff']],
  ['Windows, expired', { state: 'expired', incomplete: true, terminal: false }, ['incompleteText'], ['signInAgain', 'turnOff'], ['signIn', 'turnOff']],
  ['another system', { state: 'unsupported' }, ['unsupportedTitle'], [], []],
]) test(`page: ${name}`, () => {
  const page = draw(now)
  for (const word of words) assert.ok(page.words.includes(word), word)
  // 已登录时不再重复底部的领取说明，改在额度区块里放“领取更多额度”
  assert.equal(page.words.includes('claim'), now.state !== 'unsupported' && now.state !== 'on')
  assert.equal(page.words.includes('claimMore'), now.state === 'on')
  // 能点登录的地方都要先看到提示，其他状态不重复显示
  assert.equal(page.words.includes('noticeShared'), clicks.includes('signIn') && now.state !== 'signing')
  assert.deepEqual(page.buttons.map(button => button.children[0]), buttons)
  page.buttons.forEach(button => button.props.onClick())
  assert.deepEqual(page.clicked, clicks)
})

test('page: model switches, and the notice before the first one', () => {
  const models = [{ id: 'a', name: 'Qwen4-Max', rate: 0.4, enabled: true }, { id: 'b', name: 'GLM-5.3', rate: null, enabled: false }]
  const now = { state: 'on', running: false, models, agreed: true, used: 0.004 }
  const page = draw(now)
  const switches = page.nodes.filter(node => node.type === 'switch')
  assert.deepEqual(switches.map(node => [node.props.label, node.props.checked]), [['Qwen4-Max', true], ['GLM-5.3', false]])
  switches[1].props.onChange(true)
  assert.deepEqual(page.clicked, [['b', true]])
  // 上下文大小：每个模型一个下拉框
  const sized = draw({ ...now, contexts: [200_000, 400_000, 1_000_000], models: models.map(model => ({ ...model, context: 1_000_000 })) }), selects = sized.nodes.filter(node => node.type === 'select')
  assert.deepEqual(selects.map(node => [node.props.value, node.children.map(option => option.children[0]).join()]), [[1_000_000, '200K,400K,1M'], [1_000_000, '200K,400K,1M']])
  selects[1].props.onChange({ target: { value: '400000' } })
  assert.deepEqual(sized.clicked, [['context', 'b', 400_000]])
  assert.ok(page.words.includes('rate') && page.words.includes('used') && !page.words.includes('agreeTitle'))
  const asking = draw({ ...now, agreed: false }, { asking: 'b' })
  for (const word of ['agreeTitle', 'agreeWhole', 'agreeTools', 'agreeCredits', 'noticeShared', 'noticeNever', 'terms']) assert.ok(asking.words.includes(word), word)
  asking.buttons.filter(node => ['agree', 'notNow'].includes(node.children[0])).forEach(node => node.props.onClick())
  assert.deepEqual(asking.clicked, ['agree', 'decline'])
  assert.ok(draw({ ...now, refreshing: true }).words.includes('refreshing'))
  assert.ok(draw({ ...now, refreshFailed: true }).words.includes('refreshFailed'))
})

test('page: credits are one line, with the claim link', () => {
  const now = { state: 'on', running: false, models: [], agreed: true, used: 0 }, t = key => client.texts.zh[key]
  const show = usage => { const nodes = walk(client.QoderView({ t, now, quota: { usage }, actions: {} })).filter(node => node.type !== undefined); const card = walk(nodes.find(node => node.props['data-qoder-quota'] === '')); return { text: card.flatMap(node => node.children).filter(child => typeof child === 'string').join('|'), dots: card.filter(node => node.type === 'dot').map(node => node.props.state) } }
  // 套餐 3,000 已用完 + 组织共享 1,000,000 剩 924,697.4：合并成一行，不分档
  const both = show({ plan: { total: 3000, left: 0 }, extra: null, shared: { total: 1000000, left: 924697.4 }, expiresAt: Date.UTC(2027, 0, 10, 12), exceeded: false })
  assert.match(both.text, /已用 78,302 \/ 1,003,000 · 剩余 924,697/)
  assert.match(both.text, /套餐额度 2027-01-10 刷新/)
  assert.match(both.text, /领取更多额度/)
  assert.deepEqual(both.dots, [])
  assert.deepEqual(show({ plan: { total: 100, left: 20 }, extra: { total: 100, left: 4 }, shared: null, expiresAt: null, exceeded: false }).dots, ['warning'])
  assert.match(show({ plan: { total: 100, left: 0 }, extra: null, shared: null, expiresAt: null, exceeded: true }).text, /额度已用完。请领取更多额度/)
  assert.match(show(null).text, /暂时读不到额度/)
})

test('credits used are shown for this conversation only when it used a Qoder model', async () => {
  const asked = [], t = key => client.texts.en[key]
  const remote = { sessionUsage: async id => { asked.push(id); return { ok: true, value: { last: 0.051, total: 0.004 } } } }
  hooks.value = null
  assert.equal(client.SessionUsage({ sessionId: 's1', t, remote }), null) // 底座直接给 sessionId
  await new Promise(resolve => setImmediate(resolve))
  hooks.stop()
  assert.deepEqual(asked, ['s1'])
  assert.deepEqual(hooks.value, { last: 0.051, total: 0.004 })
  // 画出来：小于 0.01 的写成 <0.01
  hooks.freeze = true
  const drawn = walk(client.SessionUsage({ sessionId: undefined, t, remote }))
  hooks.freeze = false
  assert.deepEqual(drawn.flatMap(node => node.children), ['Qoder: 0.05 credits last turn, <0.01 in this conversation'])
})

test('page: loading, busy and errors', () => {
  assert.deepEqual(draw(undefined).words, ['loading'])
  assert.deepEqual(draw(undefined, { error: 'offline' }).words, ['offline'])
  const page = draw({ state: 'off' }, { busy: true, error: 'failed' })
  assert.ok(page.buttons.every(button => button.props.disabled))
  assert.ok(page.nodes.some(node => node.props.role === 'alert' && node.children[0] === 'failed'))
})

test('page: both languages are complete, and the calls match the host', () => {
  assert.deepEqual(Object.keys(client.texts.zh), Object.keys(client.texts.en))
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(client.id, pkg.name)
  const host = readFileSync(new URL('../lib/typert-schemas.js', import.meta.url), 'utf8')
  const methods = JSON.parse(host.match(/METHODS = (\[.*?\])/)[1].replaceAll("'", '"'))
  assert.deepEqual(client.descriptors.map(row => row.method), methods)
  assert.ok(client.descriptors.every(row => row.id === `${pkg.name}#tokenworksQoder/${row.method}`))
  // 参数名和个数与宿主一致
  const shape = text => [...text.matchAll(/(setModel|sessionUsage|quota|setContext): \[(.*)\]/g)].map(match => [match[1], [...match[2].matchAll(/parameter\('(\w+)', ([^\n]*?)\)(?=, parameter|$)/g)].map(item => [item[1], item[2]])])
  assert.deepEqual(shape(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')), shape(host))
  assert.equal(shape(host).length, 4)
  assert.ok(host.includes(`'${pkg.name}'`))
})

test('page: listed under Plugins, except where Qoder is not supported', async () => {
  const listed = async status => {
    const items = [], stops = []
    const scope = {
      locale: { register: () => () => {}, bind: () => key => key },
      remote: { $mount: async () => () => {}, tokenworksQoder: { status } },
      slots: { inject: (_name, run) => run(), register: row => { items.push(row.id) } },
      effect: run => { stops.push(run()) },
      inject: (_names, run) => run(scope),
    }
    await client.apply(scope)
    return { items, stop: () => stops.forEach(stop => stop?.()) }
  }
  const settle = () => new Promise(resolve => setImmediate(resolve))
  for (const [status, expected] of [
    [async () => ({ ok: true, value: { state: 'unsupported' } }), []],
    [async () => ({ ok: true, value: { state: 'off' } }), ['tokenworks-qoder', 'tokenworks-qoder-usage']],
    [async () => { throw new Error('offline') }, ['tokenworks-qoder', 'tokenworks-qoder-usage']],
  ]) { const page = await listed(status); await settle(); assert.deepEqual(page.items, expected) }
  let answer
  const closed = await listed(() => new Promise(resolve => { answer = resolve }))
  closed.stop(); answer({ ok: true, value: { state: 'off' } }); await settle()
  assert.deepEqual(closed.items, [])
})

test('page: the effort hint shows when a model has levels, and a failed refresh says so', () => {
  const withEffort = { id: 'a', name: 'Qwen4-Max', rate: 0.4, efforts: [{ id: 'high', name: 'High' }], enabled: true }
  const plain = { id: 'b', name: 'GLM-5.3', rate: null, enabled: false }
  const marked = draw({ state: 'on', running: false, models: [withEffort, plain], agreed: true })
  assert.ok(marked.words.some(word => word.includes('effortHint')))
  const unmarked = draw({ state: 'on', running: false, models: [plain], agreed: true })
  assert.ok(!unmarked.words.some(word => word.includes('effortHint')))
  // 读取失败时不再说“还没有读到模型”，否则用户会一直去点刷新
  const failed = draw({ state: 'on', running: false, models: [], agreed: true, refreshFailed: true })
  assert.ok(failed.words.includes('refreshFailed') && !failed.words.includes('noModels'))
})

test('page: install texts are filled in, and every failure has its own reason', () => {
  const t = key => { assert.ok(client.texts.zh[key], key); return client.texts.zh[key] }
  const words = install => walk(client.QoderView({ t, now: { state: 'missing', signedIn: false, install: { version: '1.2.6', size: 115_213_793, ...install } }, actions: {} })).flatMap(node => node.children).filter(child => typeof child === 'string').join('|')
  assert.match(words({}), /下载 1\.2\.6 版，约 116 MB/)
  assert.match(words({ stage: 'downloading', percent: 37 }), /已下载 37%/)
  assert.equal(new Set(['offline', 'damaged', 'space', 'blocked', 'failed'].map(failed => words({ failed }))).size, 5)
})

test('page: updating an old CLI shows progress, can be cancelled, and says why it failed', () => {
  const page = (install, more) => draw({ state: 'on', models: [], agreed: false, used: 0, outdated: { version: '1.1.113', tested: '1.2.6', install: { version: '1.2.6', size: 85e6, ...install } } }, more)
  const press = (view, key) => { const button = view.buttons.find(row => row.children[0] === key); assert.ok(button, key); button.props.onClick(); return view.clicked }
  assert.deepEqual(press(page({}), 'updateCli'), ['installCli'])
  for (const word of ['onTitle', 'outdatedTitle', 'outdatedText', 'updateSource', 'updateManual', 'turnOff']) assert.ok(page({}).words.includes(word), word)
  const busy = page({ stage: 'downloading', percent: 40 })
  assert.ok(busy.words.includes('downloadingTitle') && !busy.words.includes('updateSource'))
  assert.equal(busy.nodes.find(node => node.type === 'progress').props.value, 40)
  assert.deepEqual(press(busy, 'cancelInstall'), ['cancelInstall'])
  const failed = page({ failed: 'offline' })
  assert.ok(failed.nodes.some(node => node.props.role === 'alert' && node.children[0] === 'installOffline'))
  assert.deepEqual(press(failed, 'installRetry'), ['installCli'])
  assert.ok(page({}, { busy: true }).buttons.find(row => row.children[0] === 'updateCli').props.disabled)
  for (const text of Object.values(client.texts)) for (const [key, words] of [['outdatedText', ['{version}', '{tested}']], ['updateSource', ['{version}', '{size}']]]) for (const word of words) assert.ok(text[key].includes(word), `${key} ${word}`)
})
