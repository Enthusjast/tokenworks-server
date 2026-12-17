// tokenworksAccount：从 tokenworks-models 搬回来的 6 个远程方法（错误上报、换账号提示、个人模型），以及界面在这个服务
// 没挂上、挂不上、调用出错时各显示什么（审计 1215 第 3-5 节）。只用 Node 自带的模块，repo 组里就能跑；
// 用真的 zod 核对格式的那一项在 tools/build/client-bundles 装好时才跑（campus 作业和打包检查都会先装）。
// 界面 lib/client.js 由 src/client.ts 打包而成，格式直接 import lib/typert.remote-client.js（唯一来源），zod 打进产物。
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const stub = `export class RemoteError extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details } }
export function Remote(name) { return (_method, context) => { context.addInitializer(function () { (this.marked ??= []).push(name) }) } }
export class TypertRemoteService { constructor(ctx, serviceKey) { this.ctx = ctx; this.serviceKey = serviceKey } }`
const zodPath = fileURLToPath(new URL('../../../../tools/build/client-bundles/node_modules/zod/index.js', import.meta.url))
const hasZod = existsSync(zodPath)
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@deepseek-ai/dsh-typert-protocol') return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true }
    if (specifier === 'zod' && hasZod) return { url: pathToFileURL(zodPath).href, shortCircuit: true }
    return next(specifier, context)
  },
})
const { default: TokenWorksAccount } = await import('../lib/account-remote.js')
const { accountDescriptors, methods, pkg, service } = await import('../lib/account-schemas.js')
const { registerAccountRemote } = await import('../lib/index.js')

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const react = { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }), Fragment: 'Fragment',
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}], useEffect: () => {}, useRef: value => ({ current: value }) }
function loadClient(modules = {}) {
  let loaded
  const require = name => {
    if (name === 'react') return react
    if (Object.hasOwn(modules, name)) return modules[name]
    throw new Error(`unexpected require: ${name}`)
  }
  new Function('window', source)({ __ModuleLoader__: { load: entry => { loaded = entry.factory(require) } } })
  return loaded
}

// 记录调用链的 zod 替身：不装 zod 也能看清 accountDescriptors 生成的结构。
function recorder(path = 'z') {
  return new Proxy({}, { get(_, key) {
    if (key === 'path') return path
    if (typeof key === 'symbol' || key === 'then') return undefined
    return (...args) => recorder(`${path}.${key}(${args.map(show).join(',')})`)
  } })
}
const show = value => value?.path ?? (Array.isArray(value) ? `[${value.map(show)}]` : value && typeof value === 'object'
  ? `{${Object.entries(value).map(([key, item]) => `${key}:${show(item)}`)}}` : typeof value === 'function' ? `fn` : JSON.stringify(value))
const shape = descriptors => descriptors.map(row => ({ ...row, result: { ...row.result, schema: show(row.result.schema), create: show(row.result.create()) },
  parameters: row.parameters.map(parameter => ({ ...parameter, codec: { ...parameter.codec, schema: show(parameter.codec.schema), create: show(parameter.codec.create()) } })) }))

test('服务名 tokenworksAccount（宿主服务 tokenworksBootstrap 已占用），注入宿主服务，6 个方法都标成远程方法', () => {
  assert.equal(service, 'tokenworksAccount')
  assert.equal(pkg, '@ustc/tokenworks-bootstrap')
  assert.deepEqual(TokenWorksAccount.inject, ['tokenworksBootstrap'])
  const account = new TokenWorksAccount({ tokenworksBootstrap: {} })
  assert.equal(account.serviceKey, 'tokenworksAccount')
  assert.deepEqual(account.marked, methods)
  assert.deepEqual(methods, ['reportingStatus', 'setReporting', 'personalStatus', 'setPersonal', 'accountSwitchStatus', 'dismissAccountSwitch'])
  for (const method of methods) assert.equal(typeof TokenWorksAccount.prototype[method], 'function', method)
  assert.doesNotMatch(readFileSync(new URL('../lib/account-remote.js', import.meta.url), 'utf8'), /this\.#|^\s+#\w/m, 'DSH 经 Proxy 调用，不能用私有成员')
})

test('方法照搬：结果、错误码和中英文文案与原先 tokenworks-models 上的相同', async () => {
  const make = runtime => new Proxy(new TokenWorksAccount({ tokenworksBootstrap: runtime }), {})
  const rejects = async (call, code, message) => {
    let error
    try { await call() } catch (caught) { error = caught }
    assert.equal(error?.code, code)
    assert.equal(error?.message, message)
  }

  // 部署关了上报 / 个人模型 / 换账号提示：不可用，不报错。
  const bare = make({})
  assert.deepEqual(await bare.reportingStatus(), { available: false, enabled: false })
  await rejects(() => bare.setReporting(true), 'gateway/bad-request', '错误上报未启用 / Error reporting is unavailable')
  assert.deepEqual(bare.personalStatus(), { available: false, active: false })
  assert.deepEqual(bare.accountSwitchStatus(), { switched: false })
  assert.deepEqual(bare.dismissAccountSwitch(), { switched: false })

  const reporting = { status: async () => ({ enabled: true }), setEnabled: async enabled => ({ enabled }) }
  const personalState = { available: true, active: false }
  const personal = { status: () => ({ ...personalState }), set: active => { personalState.active = active; return { ...personalState } } }
  const accountSwitch = { status: () => ({ switched: true }), dismiss: () => ({ switched: false }) }
  const ready = make({ reporting, personal, accountSwitch })
  assert.deepEqual(await ready.reportingStatus(), { available: true, enabled: true })
  assert.deepEqual(await ready.setReporting(false), { available: true, enabled: false })
  assert.deepEqual(ready.personalStatus(), { available: true, active: false })
  assert.deepEqual(ready.setPersonal(true), { available: true, active: true })
  assert.deepEqual(ready.accountSwitchStatus(), { switched: true })
  assert.deepEqual(ready.dismissAccountSwitch(), { switched: false })

  const broken = make({
    reporting: { ...reporting, setEnabled: async () => { throw new Error('disk') } },
    personal: { status: () => ({ available: true, active: false }), set: () => { throw new Error('disk') } },
    accountSwitch: { ...accountSwitch, dismiss: () => { throw new Error('disk') } },
  })
  await rejects(() => broken.setReporting(true), 'gateway/internal', '无法保存错误上报设置，请重试 / Could not save the error-report setting')
  await rejects(() => broken.setPersonal(true), 'gateway/internal', '无法保存个人模型设置，请检查数据目录权限后重试 / Could not save the personal-model setting')
  await rejects(() => broken.dismissAccountSwitch(), 'gateway/internal', '无法保存，请检查数据目录权限后重试 / Could not save')
  const schoolOnly = make({ personal: { status: () => ({ available: false, active: false }), set: () => assert.fail('不应保存') } })
  await rejects(() => schoolOnly.setPersonal(true), 'gateway/bad-request', '本机只允许登录学校使用 / Personal models are disabled on this device')
})

test('宿主端挂载：加载失败只记警告，bootstrap 其余部分照常', async () => {
  const plugged = []
  await registerAccountRemote({ plugin: plugin => plugged.push(plugin) }, {}, async () => ({ default: TokenWorksAccount }))
  assert.deepEqual(plugged, [TokenWorksAccount])
  const warnings = []
  await registerAccountRemote({ plugin: () => assert.fail('不应挂载') }, { warn: message => warnings.push(message) },
    async () => { throw Object.assign(new Error('missing'), { code: 'ERR_MODULE_NOT_FOUND' }) })
  assert.deepEqual(warnings, ['tokenworks-bootstrap: 账号远程服务没有挂上：ERR_MODULE_NOT_FOUND'])
  await assert.doesNotReject(registerAccountRemote({ plugin: () => { throw new Error('duplicate') } }, {}, async () => ({ default: TokenWorksAccount })))
})

// 手写时期界面里照抄了一份 accountDescriptors，由这里逐项核对两份一致。迁到 TS 后界面直接 import
// lib/typert.remote-client.js（格式只在 lib/account-schemas.js 一份），这里改为核对界面没有另写格式、挂载的就是那一份。
test('界面挂载的描述只有一个来源：src/client.ts import lib/typert.remote-client.js，不另写格式', async () => {
  const client = readFileSync(new URL('../src/client.ts', import.meta.url), 'utf8')
  assert.match(client, /^import accountRemote from '\.\.\/lib\/typert\.remote-client\.js'$/m)
  assert.match(client, /ctx\.remote\.\$mount\(accountRemote\)/)
  assert.doesNotMatch(client, /accountDescriptors|z\.object\(|require\('zod'\)/, '界面不能再抄一份格式，也不再取 DSH 界面的 zod')
  assert.equal(loadClient().accountDescriptors, undefined, '产物不再导出照抄的 accountDescriptors')
  const host = shape(accountDescriptors(recorder()))
  assert.deepEqual(host.map(row => row.id), methods.map(method => `@ustc/tokenworks-bootstrap#tokenworksAccount/${method}`))
  assert.ok(host.every(row => row.service === 'tokenworksAccount' && row.namespace === 'tokenworksAccount'))
})

test('typert 登记：package.json 导出 ./typert、./remote，声明协议和 zod', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(manifest.exports['./typert'], './lib/typert.host.js')
  assert.equal(manifest.exports['./remote'], './lib/typert.remote-client.js')
  assert.ok(manifest.peerDependencies['@deepseek-ai/dsh-typert-protocol'])
  assert.ok(manifest.peerDependencies.zod)
  assert.ok(manifest.files.includes('lib'))
})

test('真 zod：宿主端 TYPERT 清单与严格校验（个人模型带 model，学校模式不带）', { skip: !hasZod && '没装 tools/build/client-bundles（npm ci --prefix tools/build/client-bundles --ignore-scripts）' }, async () => {
  const { TYPERT } = await import('../lib/typert.host.js')
  const { default: remote } = await import('../lib/typert.remote-client.js')
  assert.equal(TYPERT.package, '@ustc/tokenworks-bootstrap')
  assert.equal(TYPERT.face, 'host')
  assert.equal(remote.package, TYPERT.package)
  assert.equal(remote.descriptors, TYPERT.invocations)
  const row = method => TYPERT.invocations.find(item => item.method === method)
  const personal = row('personalStatus').result.schema
  assert.deepEqual(personal.parse({ available: true, active: true, model: 'deepseek-chat' }), { available: true, active: true, model: 'deepseek-chat' })
  assert.deepEqual(personal.parse({ available: true, active: true, model: null }), { available: true, active: true, model: null })
  assert.deepEqual(personal.parse({ available: true, active: false }), { available: true, active: false })
  assert.throws(() => personal.parse({ available: true, active: true, model: 1 }))
  assert.throws(() => personal.parse({ available: true, active: false, extra: 1 }))
  assert.deepEqual(row('accountSwitchStatus').result.schema.parse({ switched: true }), { switched: true })
  assert.throws(() => row('dismissAccountSwitch').result.schema.parse({ switched: true, account: 'x' }))
  assert.deepEqual(row('reportingStatus').result.schema.parse({ available: true, enabled: false }), { available: true, enabled: false })
  assert.equal(row('setPersonal').parameters[0].codec.schema.parse(true), true)
  assert.throws(() => row('setPersonal').parameters[0].codec.schema.parse('yes'))
  assert.throws(() => row('setReporting').parameters[0].codec.schema.parse(1))
  // 界面产物挂载的描述（打进产物的那份 zod 生成）与宿主端逐项相同：id、方法、参数和结果的 JSON Schema。
  const zod = await import('zod')
  const client = await withDocument(async () => {
    const { ctx, mounted } = fakeCtx({ mount: async () => async () => {} })
    loadClient().apply(ctx)
    await flush()
    return mounted[0]
  })
  assert.equal(client.package, TYPERT.package)
  assert.deepEqual(client.descriptors.map(item => item.id), TYPERT.invocations.map(item => item.id))
  const json = schema => zod.z.toJSONSchema(schema)
  for (const [index, item] of client.descriptors.entries()) {
    const host = TYPERT.invocations[index]
    const codec = item => ({ mode: item.mode, typeSymbol: item.typeSymbol, schema: json(item.schema), create: json(item.create()) })
    assert.deepEqual(codec(item.result), codec(host.result))
    assert.deepEqual({ ...item, parameters: undefined, result: undefined }, { ...host, parameters: undefined, result: undefined })
    assert.deepEqual(item.parameters.map(parameter => ({ ...parameter, codec: codec(parameter.codec) })), host.parameters.map(parameter => ({ ...parameter, codec: codec(parameter.codec) })))
    // 严格校验（多余字段报错）在界面那份上同样生效。
    assert.equal(item.result.schema.safeParse({ available: true, active: false, enabled: true, switched: true, extra: 1 }).success, false)
  }
})

// ---- 界面回退：新服务还没挂上、挂不上、调用出错时 ----

function fakeDocument() {
  const element = () => ({ style: {}, setAttribute() {}, append() {}, remove() {}, addEventListener() {}, removeEventListener() {} })
  return { createElement: element, head: { append() {} }, body: { append() {} }, documentElement: { lang: 'zh-CN' }, getElementById: () => null,
    addEventListener() {}, removeEventListener() {}, defaultView: { addEventListener() {}, removeEventListener() {} } }
}
/** apply 用的 ctx 替身。accountReady 为假时 remote.tokenworksAccount 一直不出现（还没挂上）。 */
function fakeCtx({ mount, accountReady = false, account = {} }) {
  const slots = [], injected = [], mounted = []
  const scope = remote => ({ remote, effect() {}, slots: ctx.slots, on() {} })
  const ctx = {
    remote: { $mount: async contribution => { mounted.push(contribution); return mount(contribution) } },
    provide() {}, effect() {}, on() {}, get() {},
    slots: { inject: (name, factory) => slots.push({ name, registration: factory() }), register: (options, Component) => ({ options, Component }) },
    inject: (services, callback) => {
      injected.push(services[0])
      if (services[0] === 'remote.tokenworksAccount' && accountReady) callback(scope({ tokenworksAccount: account }))
      if (services[0] === 'remote.oidcAccounts') callback(scope({ oidcAccounts: {} }))
    },
  }
  return { ctx, slots, injected, mounted }
}
const flush = async () => { for (let turn = 0; turn < 10; turn++) await Promise.resolve() }
const personalOf = slots => slots.find(slot => slot.registration.options.id === 'tokenworks-sign-in-gate').registration.options.inject().personal
const withDocument = async run => {
  globalThis.document = fakeDocument()
  try { return await run() } finally { delete globalThis.document }
}

// 手写时期还有「取不到 DSH 界面的 zod」一种挂不上；zod 现在打进产物，只剩 $mount 失败。
test('回退·挂不上（$mount 失败）：立即按个人模型不可用算——登录页照常、没有「使用个人模型」，开关和换账号提示不出现', async () => {
  await withDocument(async () => {
    const warn = mock.method(console, 'warn', () => {})
    try {
      for (const failure of [new Error('gateway/contribution-invalid'), 'rejected']) {
        const { ctx, slots, mounted } = fakeCtx({ mount: async () => { throw failure } })
        loadClient().apply(ctx)
        const personal = personalOf(slots)
        await flush()
        assert.deepEqual(personal.get(), { available: false, active: false }, '不等 5 秒')
        assert.equal(slots.some(slot => slot.name === 'settings.general.item'), false, '错误上报开关不出现（不是显示成关）')
        assert.equal(slots.some(slot => slot.registration.options.id === 'tokenworks-account-switch'), false, '换账号提示不出现')
        assert.equal(mounted.length, 1)
      }
      assert.deepEqual(warn.mock.calls.map(call => call.arguments[0]), ['tokenworks: 账号远程服务没有挂上：gateway/contribution-invalid', 'tokenworks: 账号远程服务没有挂上：rejected'])
    } finally { warn.mock.restore() }
  })
})

test('回退·还没挂上：登录页照常拦着（状态未知），开关和换账号提示不出现；挂载用本插件的包名和 6 个方法', async () => {
  await withDocument(async () => {
    const { ctx, slots, mounted, injected } = fakeCtx({ mount: () => new Promise(() => {}) })
    loadClient().apply(ctx)
    await flush()
    assert.deepEqual(injected, ['remote.tokenworksModels', 'remote.tokenworksAccount', 'remote.oidcAccounts'])
    assert.equal(mounted[0].package, '@ustc/tokenworks-bootstrap')
    assert.deepEqual(mounted[0].descriptors.map(item => item.method), methods)
    assert.equal(personalOf(slots).get(), undefined, '状态未知：SignInGate 照常显示登录页（上次是个人模型时先空白遮住）')
    assert.equal(slots.some(slot => slot.name === 'settings.general.item'), false)
    assert.equal(slots.some(slot => slot.registration.options.id === 'tokenworks-account-switch'), false)
  })
})

test('回退·服务一直不回话：5 秒后按不可用算，上次是个人模型时的空白遮罩也撤掉、露出登录页', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    await withDocument(async () => {
      const { ctx, slots } = fakeCtx({ mount: () => new Promise(() => {}) })
      loadClient().apply(ctx)
      const personal = personalOf(slots)
      mock.timers.tick(4_999)
      assert.equal(personal.get(), undefined)
      mock.timers.tick(1)
      assert.deepEqual(personal.get(), { available: false, active: false })
    })
  } finally { mock.timers.reset() }
})

test('回退·挂上了：开关和换账号提示接到 tokenworksAccount', async () => {
  await withDocument(async () => {
    const account = { reportingStatus: async () => ({ ok: true, value: { available: true, enabled: true } }) }
    const { ctx, slots } = fakeCtx({ mount: async () => async () => {}, accountReady: true, account })
    loadClient().apply(ctx)
    assert.equal(slots.find(slot => slot.name === 'settings.general.item').registration.options.inject().account, account)
    assert.equal(slots.find(slot => slot.registration.options.id === 'tokenworks-account-switch').registration.options.inject().account, account)
    assert.equal(personalOf(slots).account, account)
  })
})

test('回退·方法出错：个人模型按不可用算并 5 秒后重读，换账号提示不出现；读到后按读到的显示和轮询', async () => {
  // 轮询骨架取全局的 setTimeout、window、document、localStorage：换成替身，只记下一轮的间隔。
  const delays = []
  const environment = {
    setTimeout: (_fn, ms) => { delays.push(ms); return delays.length }, clearTimeout: () => {},
    window: { addEventListener: () => {}, removeEventListener: () => {} },
    document: { addEventListener: () => {}, removeEventListener: () => {}, visibilityState: 'visible' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  }
  // 产物里的 window 是 ModuleLoader 传进来的那个（与 DSH 相同），其余取全局。
  let loaded
  new Function('window', source)({ ...environment.window, __ModuleLoader__: { load: entry => { loaded = entry.factory(name => {
    if (name === 'react') return react
    throw new Error(`unexpected require: ${name}`)
  }) } } })
  const { watchAccount, createPersonalState, createIssueFeed } = loaded
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  for (const [key, value] of Object.entries(environment)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  try {
    const run = async account => {
      delays.length = 0
      const personal = createPersonalState(), accountSwitch = createIssueFeed()
      personal.account = account
      const stop = watchAccount(account, personal, accountSwitch)
      await flush()
      stop()
      return { personal: personal.get(), accountSwitch: accountSwitch.get(), delay: delays.at(-1) }
    }
    const failing = { personalStatus: async () => ({ ok: false, error: { code: 'gateway/invocation-unavailable', message: 'x' } }), accountSwitchStatus: async () => { throw new Error('down') } }
    assert.deepEqual(await run(failing), { personal: { available: false, active: false }, accountSwitch: null, delay: 5_000 })
    const working = model => ({ personalStatus: async () => ({ ok: true, value: { available: true, active: true, model } }), accountSwitchStatus: async () => ({ ok: true, value: { switched: true } }) })
    assert.deepEqual(await run(working('deepseek-chat')), { personal: { available: true, active: true, model: 'deepseek-chat' }, accountSwitch: 'switched', delay: 30_000 })
    assert.deepEqual(await run(working(null)), { personal: { available: true, active: true, model: null }, accountSwitch: 'switched', delay: 5_000 },
      '个人模型还没有默认模型：5 秒一轮，加好服务商后底部提示尽快更新')
  } finally {
    for (const [key, descriptor] of Object.entries(previous)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key] }
  }
})

test('回退·错误上报开关：读到之前、读失败、部署关闭时都不渲染（不显示成关）', async () => {
  // useState 的初值 null 就是「没读到」；读失败时不改它，读到后才写入。这里让 useEffect 立即执行、记下每次写入。
  const load = () => {
    const writes = []
    const effects = []
    const reactStub = { ...react, useState: initial => [typeof initial === 'function' ? initial() : initial, value => writes.push(value)], useEffect: effect => { effects.push(effect()) } }
    let loaded
    new Function('window', source)({ __ModuleLoader__: { load: entry => { loaded = entry.factory(name => {
      if (name === 'react') return reactStub
      throw new Error(`unexpected require: ${name}`)
    }) } } })
    return { module: loaded, writes, cleanup: () => effects.forEach(stop => typeof stop === 'function' && stop()) }
  }
  globalThis.document = fakeDocument()
  globalThis.MutationObserver = class { observe() {} disconnect() {} }
  try {
    const failing = load()
    assert.equal(failing.module.ErrorReportRow({ account: { reportingStatus: async () => { throw new Error('down') } } }), null)
    await flush()
    assert.deepEqual(failing.writes, [], '读失败：状态保持 null')
    const rejected = load()
    assert.equal(rejected.module.ErrorReportRow({ account: { reportingStatus: async () => ({ ok: false, error: { code: 'gateway/internal' } }) } }), null)
    await flush()
    assert.deepEqual(rejected.writes, [], '返回错误：状态保持 null')
    const working = load()
    assert.equal(working.module.ErrorReportRow({ account: { reportingStatus: async () => ({ ok: true, value: { available: false, enabled: false } }) } }), null)
    await flush()
    assert.deepEqual(working.writes, [{ available: false, enabled: false }], '读到后写入；部署关闭时 available 为假，下次渲染仍为 null')
    const unmounted = load()
    unmounted.module.ErrorReportRow({ account: { reportingStatus: async () => ({ ok: true, value: { available: true, enabled: true } }) } })
    unmounted.cleanup()
    await flush()
    assert.deepEqual(unmounted.writes, [], '卸载后读到的结果不再写入')
  } finally { delete globalThis.document; delete globalThis.MutationObserver }
})
