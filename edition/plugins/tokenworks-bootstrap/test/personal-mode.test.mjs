// 个人模型：部署开关、本机记录、默认模型改到用户自己的服务商、未登录时的提示。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { adoptPersonalDefault, createPersonalMode, personalDefaultModel, personalModeStore } from '../lib/personal-mode.js'
import { notReadyMessage, PERSONAL_NOT_READY_MESSAGE } from '../lib/gateway-route.js'

const memory = (initial = false) => {
  let value = initial
  return { load: () => value, save: next => { value = next }, get value() { return value } }
}
const defaults = (current = { provider: 'ustc-llm', model: 'auto' }) => {
  const saved = []
  return { saved, currentSelection: () => current, saveSelection: async next => { saved.push(next); current = next } }
}
const llm = providers => ({
  listProviders: () => Object.keys(providers).map(id => ({ id })),
  listModels: async id => { if (providers[id] instanceof Error) throw providers[id]; return providers[id] },
})

test('本机记录：没有文件按未选，保存后只有本人可读', { skip: process.platform === 'win32' }, () => {
  const file = join(mkdtempSync(join(tmpdir(), 'tw-personal-')), 'tokenworks-personal.json')
  const store = personalModeStore(file)
  assert.equal(store.load(), false)
  store.save(true)
  assert.equal(store.load(), true)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { active: true })
  assert.equal(statSync(file).mode & 0o777, 0o600)
  // 原子写：临时文件改名后不留下
  assert.deepEqual(readdirSync(dirname(file)), [basename(file)])
  writeFileSync(file, '{broken')
  assert.equal(store.load(), false)
})

test('deploymentMode=school 时不可用，已有的记录也不生效', () => {
  const store = memory(true)
  const mode = createPersonalMode({ mode: 'school', store })
  assert.deepEqual(mode.status(), { available: false, active: false })
  assert.deepEqual(mode.set(true), { available: false, active: false })
  assert.equal(store.value, true, '不改本机记录')
})

test('默认 any：选上后记下来并立即尝试换默认模型，再选一次不重复保存', async () => {
  const store = memory(false)
  let adopted = 0, changes = []
  const mode = createPersonalMode({ mode: 'any', store, adopt: async () => { adopted++ }, onChange: value => changes.push(value) })
  assert.deepEqual(mode.status(), { available: true, active: false })
  assert.equal(await mode.nudge(), null, '没选个人模型时不动默认模型')
  assert.deepEqual(mode.set(true), { available: true, active: true, model: null })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(store.value, true)
  assert.equal(adopted, 1)
  mode.set(true)
  assert.deepEqual(changes, [true])
  mode.set(false)
  assert.equal(store.value, false)
  assert.deepEqual(changes, [true, false])
})

test('保存失败时状态不变，错误交给调用方', () => {
  const mode = createPersonalMode({ mode: 'any', store: { load: () => false, save: () => { throw new Error('EACCES') } } })
  assert.throws(() => mode.set(true), /EACCES/)
  assert.deepEqual(mode.status(), { available: true, active: false })
})

test('同时只换一次默认模型，失败只记日志', async () => {
  let calls = 0, release
  const warnings = []
  const mode = createPersonalMode({ mode: 'any', store: memory(true), log: { warn: msg => warnings.push(msg) },
    adopt: () => { calls++; return new Promise((_, reject) => { release = () => reject(new Error('boom')) }) } })
  const first = mode.nudge()
  assert.equal(mode.nudge(), first)
  await new Promise(resolve => setImmediate(resolve))
  release()
  await first
  assert.equal(calls, 1)
  assert.match(warnings[0], /boom/)
})

test('默认模型停在学校路由时换成第一个有模型的个人服务商', async () => {
  const service = defaults()
  const next = await adoptPersonalDefault(service, llm({ 'ustc-llm': [{ id: 'auto' }], broken: new Error('no key'), empty: [], deepseek: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] }), 'ustc-llm')
  assert.deepEqual(next, { provider: 'deepseek', model: 'deepseek-chat' })
  assert.deepEqual(service.saved, [next])
})

test('用户已选了别的服务商时不改；没有个人服务商时也不改', async () => {
  const chosen = defaults({ provider: 'kimi', model: 'kimi-k2' })
  assert.equal(await adoptPersonalDefault(chosen, llm({ deepseek: [{ id: 'deepseek-chat' }] }), 'ustc-llm'), null)
  assert.deepEqual(chosen.saved, [])
  const school = defaults()
  assert.equal(await adoptPersonalDefault(school, llm({ 'ustc-llm': [{ id: 'auto' }] }), 'ustc-llm'), null)
  assert.deepEqual(school.saved, [])
  assert.equal(await adoptPersonalDefault(undefined, llm({}), 'ustc-llm'), null)
})

test('个人模型下未登录：提示去选自己的模型，而不是去登录', () => {
  assert.equal(notReadyMessage({ state: 'signed-out', issue: null }, { personal: true }), PERSONAL_NOT_READY_MESSAGE)
  assert.match(notReadyMessage({ state: 'signed-out', issue: null }), /尚未登录统一身份认证/)
  // 已经在登录学校（取配置中）时按学校的状态说明。
  assert.match(notReadyMessage({ state: 'idle', issue: null }, { personal: true }), /正在获取学校模型配置/)
})

test('登录学校取到配置后自动退出个人模型', async () => {
  const { leavePersonalOnSchoolConfig } = await import('../lib/index.js')
  const listeners = new Set()
  let config = null
  const runtime = { subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) }, currentConfig: () => config }
  const store = memory(true)
  const personal = createPersonalMode({ mode: 'any', store })
  leavePersonalOnSchoolConfig(runtime, personal)
  for (const listener of listeners) listener()
  assert.equal(personal.active(), true, '配置没到（未登录、正在取）时保持')
  config = { models: [] }
  for (const listener of listeners) listener()
  assert.equal(personal.active(), false)
  assert.equal(store.value, false)
})

test('个人模型的状态带当前默认模型：还停在学校路由或没有时为 null，学校模式不带', () => {
  let current = { provider: 'ustc-llm', model: 'auto' }
  const selection = { currentSelection: () => current }
  const mode = createPersonalMode({ mode: 'any', store: memory(false), current: () => personalDefaultModel(selection, 'ustc-llm') })
  assert.deepEqual(mode.status(), { available: true, active: false }, '学校模式保持原样')
  assert.deepEqual(mode.set(true), { available: true, active: true, model: null })
  current = { provider: 'deepseek', model: 'deepseek-chat' }
  assert.deepEqual(mode.status(), { available: true, active: true, model: 'deepseek-chat' })
  assert.deepEqual(mode.set(false), { available: true, active: false })
})

test('personalDefaultModel：读不到默认模型或模型名为空时按没有算', () => {
  assert.equal(personalDefaultModel(undefined, 'ustc-llm'), null)
  assert.equal(personalDefaultModel({ currentSelection: () => { throw new Error('not ready') } }, 'ustc-llm'), null)
  assert.equal(personalDefaultModel({ currentSelection: () => ({ provider: 'kimi', model: '' }) }, 'ustc-llm'), null)
  assert.equal(personalDefaultModel({ currentSelection: () => ({ provider: 'ustc-llm', model: 'auto' }) }, 'ustc-llm'), null)
  assert.equal(personalDefaultModel({ currentSelection: () => ({ provider: 'kimi', model: 'kimi-k2' }) }, 'ustc-llm'), 'kimi-k2')
  const broken = createPersonalMode({ mode: 'any', store: memory(true), current: () => { throw new Error('boom') } })
  assert.deepEqual(broken.status(), { available: true, active: true, model: null })
})
