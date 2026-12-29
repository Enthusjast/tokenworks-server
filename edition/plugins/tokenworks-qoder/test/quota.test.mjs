// 剩余额度：用模拟的 SDK 核对它怎样启动、读取和收尾。真实 SDK 的结果见 README。
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readUsage } from '../lib/quota.js'
import { PROVIDER } from '../lib/llm.js'
import { WORK_BASE, workPrefix } from '../lib/one-shot.js'
import { alive, setup, until } from './harness.mjs'

// 2026-12-27 用真实 SDK 1.0.63 读到的形状，数字和编号已换掉。
const REAL = { userId: 'SECRET-ID', userType: 'teams', totalUsagePercentage: 100, expiresAt: 1799596800000, isQuotaExceeded: false,
  userQuota: { total: 3000, used: 3000, remaining: 0, percentage: 100, unit: 'credits' }, orgResourcePackage: { used: 100, cap: 1000, remaining: 900, percentage: 10, available: true, unit: 'credits' }, session: { total_credits: 0 } }
const SHOWN = { plan: { total: 3000, left: 0 }, extra: null, shared: { total: 1000, left: 900 }, expiresAt: 1799596800000, exceeded: false }

/** 按文档的用法启动进程、问一次、等回答。 */
function fakeSdk(seen = {}, info = REAL, close = child => child.kill('SIGTERM')) {
  return async () => ({
    qodercliAuth: () => 'cli',
    ProcessTransport: { default: { create: options => ({ single: options.id }) } },
    query({ prompt, options }) {
      seen.options = options
      const child = options.spawnQoderCLIProcess({ command: options.pathToQoderCLIExecutable, args: ['--sdk'], cwd: options.cwd, env: { ...options.env, QODER_SDK_ENTRY: 'x' }, signal: new AbortController().signal })
      void (async () => { for await (const message of prompt) seen.sent = message })()
      let ready = false
      return {
        initializationResult: async () => { ready = true },
        getUsageInfo: () => !ready ? Promise.resolve(null) : new Promise((resolve, reject) => { child.once('exit', () => reject(new Error('SECRET-DETAIL'))); child.stdout.once('data', () => resolve(info)); child.stdin.write('ask\n') }),
        close: () => close(child),
      }
    },
  })
}
const leftovers = root => readdirSync(WORK_BASE).filter(name => name.startsWith(workPrefix(root)))
const seenBy = host => JSON.parse(readFileSync(join(host.base, 'sdk.json'), 'utf8'))

test('keeps only the numbers to show, and never the misleading overall percentage', () => {
  assert.deepEqual(readUsage(REAL), SHOWN)
  assert.doesNotMatch(JSON.stringify(readUsage(REAL)), /SECRET|teams/)
  assert.deepEqual(readUsage({ userQuota: { total: 100, used: 30 } }).plan, { total: 100, left: 70 })
  assert.equal(readUsage({ userQuota: { total: 100, used: 1 }, orgResourcePackage: { cap: 5, remaining: 5, available: false } }).shared, null)
  assert.equal(readUsage({ isQuotaExceeded: true }).exceeded, true)
  for (const nothing of [null, undefined, 'x', {}, { userQuota: { total: 0 } }, { userQuota: { total: 'NaN', used: 1 } }]) assert.equal(readUsage(nothing), null)
})

test('reads the credits without sending a message, and leaves nothing behind', async t => {
  const seen = {}, host = setup(t, { quotaOptions: { loadSdk: fakeSdk(seen) } })
  process.env.QODERCN_PERSONAL_ACCESS_TOKEN = 'from-user'; t.after(() => delete process.env.QODERCN_PERSONAL_ACCESS_TOKEN)
  const { usage, at } = await host.actions.quota(false)
  assert.deepEqual(usage, SHOWN)
  assert.ok(at > 0)
  assert.equal(seen.sent, undefined)
  assert.deepEqual([seen.options.tools, seen.options.settingSources, seen.options.strictMcpConfig, seen.options.persistSession], [[], [], true, false])
  assert.deepEqual(seen.options.transport.create({ id: 7 }), { single: 7 }) // 不用 SDK 自己的共享守护进程
  const child = seenBy(host)
  assert.deepEqual(child.env.sort(), ['QODERCN_CONFIG_DIR', 'QODER_SDK_ENTRY'])
  assert.ok(!alive(child.pid))
  assert.deepEqual(leftovers(host.root), [])
  assert.deepEqual(readdirSync(join(host.root, 'logs/runs')), [])
  // 30 秒内重复打开页面不再启动进程，点“刷新”才重新读；同时读只启动一次
  await host.actions.quota(false)
  assert.equal(host.subprocess.spawned, 1)
  await Promise.all([host.actions.quota(true), host.actions.quota(true)])
  assert.equal(host.subprocess.spawned, 2)
})

test('an SDK that fails to close still gets its result used and its process cleaned up', async t => {
  for (const close of [() => { throw new Error('SECRET-DETAIL') }, async () => { throw new Error('SECRET-DETAIL') }]) {
    const host = setup(t, { quotaOptions: { loadSdk: fakeSdk({}, REAL, close) } })
    assert.deepEqual((await host.actions.quota(true)).usage, SHOWN)
    assert.ok(!alive(seenBy(host).pid))
    assert.deepEqual(leftovers(host.root), [])
  }
})

test('cannot read: no old numbers, no raw error', async t => {
  const host = setup(t, { quotaOptions: { loadSdk: fakeSdk(), timeoutMs: 1_500 } })
  assert.ok((await host.actions.quota(false)).usage)
  for (const how of ['exit', 'hang']) {
    writeFileSync(join(host.root, 'quota'), how)
    assert.deepEqual(await host.actions.quota(true), { usage: null, at: null })
    assert.ok(!alive(seenBy(host).pid))
  }
  const missing = setup(t, { quotaOptions: { loadSdk: async () => { throw new Error('Cannot find package') } } })
  assert.deepEqual(await missing.actions.quota(true), { usage: null, at: null })
  const off = setup(t, { signedIn: false, quotaOptions: { loadSdk: fakeSdk() } })
  assert.deepEqual(await off.actions.quota(true), { usage: null, at: null })
  assert.equal(off.subprocess.spawned, 0)
  assert.deepEqual([leftovers(host.root), leftovers(missing.root)], [[], []])
})

test('turning Qoder off stops a running check', async t => {
  const host = setup(t, { quotaOptions: { loadSdk: fakeSdk() } })
  writeFileSync(join(host.root, 'quota'), 'hang')
  const reading = host.actions.quota(true)
  await until(() => seenBy(host).pid)
  assert.equal((await host.actions.turnOff()).state, 'off')
  assert.equal((await reading).usage, null)
  assert.ok(!alive(seenBy(host).pid) && !existsSync(host.root))
})

test('the model list shows the Qoder group title, credit lines and a claim link', async t => {
  const info = host => host.routes.get(PROVIDER)?.providerInfo(PROVIDER)
  const host = setup(t, { quotaOptions: { loadSdk: fakeSdk() } })
  await host.actions.refreshModels()
  await host.actions.setModel('qfmodel', true, true)
  await until(() => info(host)?.note !== undefined)
  assert.equal(info(host).name, 'Alibaba · Qoder CN Teams (donated)')
  // 套餐 3,000 已用完；组织共享 1,000 用了 100。到期日按插件自己的写法取，避免时区差异。
  assert.deepEqual(info(host).note.lines, [
    `Plan credits 3,000 / 3,000 · left 0 · refreshes ${new Date(REAL.expiresAt).toLocaleDateString('sv-SE')}`,
    'Shared package 100 / 1,000 · left 900',
  ])
  assert.deepEqual(info(host).note.link, { label: 'Claim more credits', url: 'https://tokenworks.ustc.edu.cn/qoder/' })
  assert.ok(host.emitted.includes(`llm/models-updated ${PROVIDER}`))
  // 读不到额度时只有标题，不留旧数字
  writeFileSync(join(host.root, 'quota'), 'exit')
  await host.actions.quota(true)
  await until(() => info(host)?.note === undefined)
  assert.equal(info(host).name, 'Alibaba · Qoder CN Teams (donated)')
  assert.deepEqual(leftovers(host.root), [])
})
