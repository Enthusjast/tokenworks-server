// 能力处理器：参数先过协议校验再碰依赖，结果摆成协议规定的形状。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createCapabilityHandlers} from '../lib/electron/capabilities.mjs'
import {validateCapabilityResult} from '../lib/connector-protocol.mjs'

function fakes() {
  const calls = []
  const record = (name, value) => { calls.push([name, value]); return value }
  return {
    calls,
    deps: {
      openExternal: url => { record('openExternal', url) },
      pickDirectory: title => { record('pickDirectory', title); return '/data/old' },
      confirm: request => { record('confirm', request); return true },
      notify: value => { record('notify', value) },
      clipboard: {
        readText: () => { record('readText'); return '剪贴板内容' },
        writeText: text => { record('writeText', text) },
      },
      browser: url => { record('browser', url); return true },
      microphone: {status: () => { record('microphone'); return 'granted' }},
      secureStorage: {
        status: () => { record('secureStatus'); return {available: true, backend: 'kwallet'} },
        encrypt: value => { record('encrypt', value); return {data: Buffer.from('enc:' + value.data.toString('utf8')).toString('base64')} },
        decrypt: value => { record('decrypt', value); return {data: Buffer.from('dec:' + value.data.toString('utf8')).toString('base64')} },
      },
    },
  }
}

test('只为注入了依赖的能力生成处理器', () => {
  const {deps} = fakes()
  assert.deepEqual(Object.keys(createCapabilityHandlers(deps)).sort(),
    ['browser', 'clipboard', 'confirm', 'microphone', 'notifications', 'openExternal', 'pickDirectory', 'secureStorage'])
  assert.deepEqual(Object.keys(createCapabilityHandlers({openExternal: deps.openExternal, clipboard: deps.clipboard})).sort(), ['clipboard', 'openExternal'])
  assert.deepEqual(createCapabilityHandlers({}), {})
})

test('参数归一化后交给依赖，返回协议规定的结果形状', async () => {
  const {calls, deps} = fakes()
  const handlers = createCapabilityHandlers(deps)
  const url = 'https://example.edu/a'
  const cases = [
    ['openExternal', {url, junk: 1}, {}, ['openExternal', url]],
    ['pickDirectory', {title: '选择目录', junk: 1}, {path: '/data/old'}, ['pickDirectory', '选择目录']],
    ['confirm', {kind: 'reset-identity', title: '标题', detail: '细节', junk: 1}, {confirmed: true}, ['confirm', {kind: 'reset-identity', title: '标题', detail: '细节'}]],
    ['notifications', {title: '标题', body: '正文', silent: false, junk: 1}, {}, ['notify', {title: '标题', body: '正文', silent: false}]],
    ['clipboard', {op: 'readText'}, {text: '剪贴板内容'}, ['readText', undefined]],
    ['clipboard', {op: 'writeText', text: '写入', junk: 1}, {}, ['writeText', '写入']],
    ['browser', {op: 'open', url}, {opened: true}, ['browser', url]],
    ['microphone', {op: 'status'}, {status: 'granted'}, ['microphone', undefined]],
    ['secureStorage', {op: 'status'}, {available: true, backend: 'kwallet'}, ['secureStatus', undefined]],
    ['secureStorage', {op: 'encrypt', data: 'aGVsbG8='}, {data: Buffer.from('enc:hello').toString('base64')}, ['encrypt', {data: Buffer.from('hello')}]],
    ['secureStorage', {op: 'decrypt', data: 'YWJj'}, {data: Buffer.from('dec:abc').toString('base64')}, ['decrypt', {data: Buffer.from('abc')}]],
  ]
  for (const [capability, params, expected, call] of cases) {
    const result = await handlers[capability](params)
    assert.deepEqual(result, expected, capability)
    assert.deepEqual(validateCapabilityResult(capability, result), expected, capability + ' 的结果必须过得了协议校验')
    assert.deepEqual(calls.at(-1), call, capability)
  }
  assert.equal(calls.length, cases.length)
})

test('参数不合法时在碰依赖之前就拒绝', async () => {
  const {calls, deps} = fakes()
  const handlers = createCapabilityHandlers(deps)
  const url = 'https://example.edu/a'
  const invalid = [
    ['openExternal', {url: 'http://example.edu/a'}],
    ['openExternal', {url: 'https://user:pass@example.edu/a'}],
    ['openExternal', {}],
    ['openExternal', null],
    ['pickDirectory', {title: 1}],
    ['pickDirectory', null],
    ['confirm', {kind: 'has space', title: '标题'}],
    ['confirm', {kind: 'reset-identity'}],
    ['confirm', {kind: 'reset-identity', title: ''}],
    ['notifications', {}],
    ['notifications', {title: 1}],
    ['notifications', {title: '标题', silent: 'yes'}],
    ['clipboard', {op: 'read'}],
    ['clipboard', {op: 'writeText'}],
    ['clipboard', {op: 'writeText', text: 1}],
    ['browser', {op: 'close', url}],
    ['browser', {op: 'open', url: 'ftp://example.edu/a'}],
    ['microphone', {op: 'listen'}],
    ['microphone', {}],
    ['secureStorage', {op: 'encrypt'}],
    ['secureStorage', {op: 'encrypt', data: 'not base64!'}],
    ['secureStorage', {op: 'encrypt', data: 'aGVsbG8'}],
    ['secureStorage', {op: 'seal', data: 'aGVsbG8='}],
  ]
  for (const [capability, params] of invalid) {
    await assert.rejects(handlers[capability](params), error => error.code === 'invalid-params', `${capability} ${JSON.stringify(params)}`)
  }
  assert.deepEqual(calls, [], '不合法的参数不会传到 Electron 依赖')
})

test('依赖的各种返回值都摆成确定的形状', async () => {
  const {deps} = fakes()
  const pick = value => createCapabilityHandlers({pickDirectory: () => value}).pickDirectory({})
  assert.deepEqual(await pick({path: '/data/x'}), {path: '/data/x'})
  assert.deepEqual(await pick({path: null}), {path: null})
  assert.deepEqual(await pick(null), {path: null})
  assert.deepEqual(await pick(undefined), {path: null})

  const confirm = value => createCapabilityHandlers({confirm: () => value}).confirm({kind: 'k', title: 't'})
  assert.deepEqual(await confirm(true), {confirmed: true})
  assert.deepEqual(await confirm({confirmed: true}), {confirmed: true})
  assert.deepEqual(await confirm({confirmed: false}), {confirmed: false})
  assert.deepEqual(await confirm('yes'), {confirmed: false}, '只有真正的 true 才算确认')
  assert.deepEqual(await confirm({confirmed: 'yes'}), {confirmed: false})
  assert.deepEqual(await confirm(undefined), {confirmed: false})

  const browser = value => createCapabilityHandlers({browser: () => value}).browser({op: 'open', url: 'https://example.edu/a'})
  assert.deepEqual(await browser(true), {opened: true})
  assert.deepEqual(await browser(false), {opened: false})
  assert.deepEqual(await browser({opened: true}), {opened: false})

  // 结果校验是客户端的事：这里原样把依赖给的结果交出去。
  const microphone = createCapabilityHandlers({microphone: {status: () => 'weird'}})
  assert.deepEqual(await microphone.microphone({op: 'status'}), {status: 'weird'})
})

test('依赖失败时原样上抛，日志里只有能力名和错误码', async () => {
  const logged = []
  const failure = Object.assign(new Error('系统凭据存储不可用'), {code: 'secure-unavailable'})
  const handlers = createCapabilityHandlers({
    secureStorage: {status: () => { throw failure }},
    openExternal: () => { throw new TypeError('没有 code 的错误') },
    log: event => logged.push(event),
  })
  await assert.rejects(handlers.secureStorage({op: 'status'}), error => error === failure)
  await assert.rejects(handlers.openExternal({url: 'https://example.edu/a'}), {name: 'TypeError'})
  assert.deepEqual(logged, [{capability: 'secureStorage', code: 'secure-unavailable'}, {capability: 'openExternal', code: 'TypeError'}])
})
