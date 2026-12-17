import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TIMEOUTS, containedNotice, createPluginContainment, isProgrammingError, readContainedPlugins, userPluginEntries } from '../lib/plugin-containment.js'

async function home(t) {
  const dir = await mkdtemp(join(tmpdir(), 'tw-contained-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
// 事件总线交给 applies/absorb 的是注册监听的上下文；这里只用到 fiber.entry.id。
const ctxOf = id => ({ fiber: { entry: id === undefined ? undefined : { id } } })
const bundles = [
  { name: 'dsh-plugin-memory', installed: true, availability: 'profile', rows: [{ rowId: 'memory', entryId: 'include:memory' }, { rowId: 'off' }] },
  { name: '@deepseek-ai/dsh-base', installed: false, availability: 'installation', rows: [{ rowId: 'agents', entryId: 'include:agents' }] },
  { name: '@deepseek-ai/dsh-experimental-terminal-bundle', installed: true, availability: 'installation', rows: [{ rowId: 't', entryId: 'include:terminal' }] },
  { name: '@eduwork/dsh-memory', installed: true, availability: 'profile', rows: [{ rowId: 'm', entryId: 'include:campus-memory' }] },
  { name: 'gone', installed: true, availability: 'missing', rows: [] },
]
const bundled = new Set(['@eduwork/dsh-memory'])
const oldApi = () => { try { ({}).roots() } catch (error) { return error } }

test('只认用户装进插件配置目录、安装包不带、也不是内置校园包的插件', () => {
  assert.deepEqual([...userPluginEntries(bundles, bundled)], [['include:memory', 'dsh-plugin-memory']])
  assert.deepEqual([...userPluginEntries(null)], [])
})

test('只把程序错误算作可以跳过的', () => {
  assert.equal(isProgrammingError(oldApi()), true)
  assert.equal(isProgrammingError(new ReferenceError('x')), true)
  assert.equal(isProgrammingError({ name: 'TypeError', message: 'from another module instance' }), true)
  assert.equal(isProgrammingError(new Error('refused by policy')), false)
  assert.equal(isProgrammingError(new RangeError('x')), false)
  assert.equal(isProgrammingError('TypeError'), false)
  assert.equal(isProgrammingError(null), false)
})

test('自装插件调用已删除的接口：跳过、停用、记录、上报各一次；别的插件和别的错误不动', async t => {
  const dir = await home(t), disabled = [], reports = [], logs = []
  const containment = createPluginContainment({ home: dir, listBundles: async () => bundles, bundled: async () => bundled, log: message => logs.push(message),
    disable: async name => { disabled.push(name) }, report: event => { reports.push(event) }, now: () => Date.parse('2026-11-20T08:00:00Z'), wait: async () => {} })
  // 还没读到插件列表时什么都不兜。
  assert.equal(containment.applies(ctxOf('include:memory')), false)
  await containment.refresh()

  assert.equal(containment.applies(ctxOf('include:memory')), true)
  assert.equal(containment.applies(ctxOf('include:memory:child')), true, '插件自己加载的子插件算它的')
  assert.equal(containment.applies(ctxOf('include:agents')), false)
  assert.equal(containment.applies(ctxOf('include:terminal')), false)
  assert.equal(containment.applies(ctxOf('include:campus-memory')), false)
  assert.equal(containment.applies(ctxOf('include:memory-other')), false, '只是名字前缀相同的不算')
  assert.equal(containment.applies(ctxOf(undefined)), false)
  assert.equal(containment.applies({}), false)

  const error = oldApi()
  assert.equal(containment.absorb(ctxOf('include:memory'), error, 'agent/created'), true)
  assert.equal(containment.absorb(ctxOf('include:memory:child'), error, 'agent/created'), true)
  assert.equal(containment.absorb(ctxOf('include:memory'), new Error('refused by policy'), 'agent/created'), false, '有意抛出的错误照旧生效')
  assert.equal(containment.absorb(ctxOf('include:agents'), error, 'agent/created'), false, '安装包自带的不兜')
  await containment.settled()

  assert.deepEqual(disabled, ['dsh-plugin-memory'])
  assert.deepEqual(reports, [{ type: 'plugin-contained', reason: 'agent-created/typeerror' }])
  assert.equal(logs.length, 1)
  assert.match(logs[0], /^tokenworks-plugins: contained dsh-plugin-memory on agent\/created: TypeError: .*roots is not a function/)
  assert.deepEqual(await readContainedPlugins(dir), [{ name: 'dsh-plugin-memory', containedAt: '2026-11-20T08:00:00.000Z', disabled: true }])
})

test('停用失败也照样跳过并记录；上报或记录出错不影响隔离', async t => {
  const dir = await home(t), logs = []
  const containment = createPluginContainment({ home: dir, listBundles: async () => bundles, log: message => logs.push(message), wait: async () => {},
    disable: async () => false, report: () => { throw Error('offline') } })
  await containment.refresh()
  assert.equal(containment.absorb(ctxOf('include:memory'), oldApi(), Symbol('private')), true)
  await containment.settled()
  assert.equal((await readContainedPlugins(dir))[0].disabled, false)

  const broken = createPluginContainment({ home: join(dir, 'missing'), listBundles: async () => { throw Error('no manager') }, log: message => logs.push(message), wait: async () => {} })
  await broken.refresh()
  assert.equal(broken.applies(ctxOf('include:memory')), false)
  assert.ok(logs.some(line => line.includes('containment list failed')))
})

test('监听一直不返回：只对新建会话这类事件限时，到时间按超时停用', async t => {
  const dir = await home(t), disabled = [], reports = []
  const containment = createPluginContainment({ home: dir, listBundles: async () => bundles, wait: async () => {},
    disable: async name => { disabled.push(name) }, report: event => { reports.push(event) } })
  await containment.refresh()
  assert.equal(TIMEOUTS['agent/created'], 30000)
  assert.equal(containment.timeout(ctxOf('include:memory'), 'agent/created'), 30000)
  assert.equal(containment.timeout(ctxOf('include:memory'), 'agent/turn-stopping'), undefined, '没列的事件不限时')
  assert.equal(containment.timeout(ctxOf('include:memory'), 'constructor'), undefined)
  assert.equal(containment.timeout(ctxOf('include:memory'), Symbol('agent/created')), undefined)
  assert.equal(containment.timeout(ctxOf('include:agents'), 'agent/created'), undefined, '安装包自带的不限时')

  const stuck = Object.assign(new Error('listener did not settle within 30000 ms'), { name: 'ListenerTimeoutError' })
  assert.equal(containment.absorb(ctxOf('include:agents'), stuck, 'agent/created'), false)
  assert.equal(containment.absorb(ctxOf('include:memory'), stuck, 'agent/created'), true)
  await containment.settled()
  assert.deepEqual(disabled, ['dsh-plugin-memory'])
  assert.deepEqual(reports, [{ type: 'plugin-contained', reason: 'agent-created/timeout' }])
})

test('插件列表变化后重新识别', async t => {
  let current = bundles
  const containment = createPluginContainment({ home: await home(t), listBundles: async () => current, wait: async () => {} })
  await containment.refresh()
  const ctx = ctxOf('include:memory')
  assert.equal(containment.applies(ctx), true)
  current = []
  await containment.refresh()
  assert.equal(containment.applies(ctx), false)
})

test('提示：没看过的才列出，看过后同一次不再提示，再出一次又提示；记录损坏时为空', async t => {
  const dir = await home(t), notice = containedNotice({ home: dir })
  assert.deepEqual(await notice.pending(), [])
  await writeFile(join(dir, '.tokenworks-contained-plugins.json'), '{')
  assert.deepEqual(await notice.pending(), [])
  const record = contained => writeFile(join(dir, '.tokenworks-contained-plugins.json'), JSON.stringify({ contained }))
  await record([{ name: 'dsh-plugin-memory', containedAt: '2026-11-20T08:00:00.000Z', disabled: true }, { name: 1 }, null])
  assert.deepEqual(await notice.pending(), ['dsh-plugin-memory'])
  await notice.acknowledge(['other'])
  assert.deepEqual(await notice.pending(), ['dsh-plugin-memory'])
  await notice.acknowledge(['dsh-plugin-memory'])
  assert.deepEqual(await notice.pending(), [])
  assert.deepEqual(JSON.parse(await readFile(join(dir, '.tokenworks-contained-notice.json'), 'utf8')), { seen: ['dsh-plugin-memory@2026-11-20T08:00:00.000Z'] })
  await record([{ name: 'dsh-plugin-memory', containedAt: '2026-11-20T08:00:00.000Z' }, { name: 'dsh-plugin-memory', containedAt: '2026-11-21T08:00:00.000Z' }])
  assert.deepEqual(await notice.pending(), ['dsh-plugin-memory'])
})
