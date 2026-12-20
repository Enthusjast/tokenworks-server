// 控制面内核（Phase 9 / D）：布局、注册表、令牌校验、调度后端、任务队列、备份、闲置回收、版本库。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, utimesSync, writeFileSync,
} from 'node:fs'
import { rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import {
  CONTROL_SCHEMA_VERSION, instanceEnv, instanceIdFor, resolveControl, validateInstanceId,
} from '../../edition/runtime/control/layout.mjs'
import { createRegistry } from '../../edition/runtime/control/registry.mjs'
import { AuthError, createTokenVerifier } from '../../edition/runtime/control/auth.mjs'
import { createScheduler, podmanRunArgs, unitFile } from '../../edition/runtime/control/scheduler.mjs'
import { createJobs } from '../../edition/runtime/control/jobs.mjs'
import { createBackup } from '../../edition/runtime/control/backup.mjs'
import { createIdle } from '../../edition/runtime/control/idle.mjs'
import { createVersions } from '../../edition/runtime/control/versions.mjs'

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0)
const roots = []
process.on('exit', () => { for (const root of roots) rmSync(root, { recursive: true, force: true }) })

function controlRoot() {
  const root = mkdtempSync(join(tmpdir(), 'tokenworks-control-'))
  roots.push(root)
  return resolveControl({ TOKENWORKS_CONTROL_ROOT: root })
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

/** 等到条件成立：任务循环只靠微任务与立即回调推进，不会拖到定时器。 */
async function until(check, label) {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (check()) return
    await new Promise(resolve => setImmediate(resolve))
  }
  throw new Error(`等了太久：${label}`)
}

/** 记录调用的 exec：按顺序吐预设的结果，没有预设就成功。 */
function recorder(responses = []) {
  const calls = []
  const exec = (command, args, options) => {
    calls.push({ command, args, options })
    const next = responses.length > 0 ? responses.shift() : { status: 0, stdout: '', stderr: '' }
    return typeof next === 'function' ? next(command, args, options) : next
  }
  return { calls, exec }
}

function seedInstance(control, id) {
  const target = control.instance(id)
  for (const name of ['data', 'state', 'config']) mkdirSync(join(target.dir, name), { recursive: true })
  return target
}

// —— 布局 ——

test('布局：控制面文件、实例目录与五个环境变量', () => {
  const control = controlRoot()
  assert.equal(control.root, resolveControl({ TOKENWORKS_CONTROL_ROOT: control.root }).root)
  assert.equal(control.registryFile, join(control.root, 'instances.json'))
  assert.equal(control.jobsFile, join(control.root, 'jobs.json'))
  assert.equal(control.auditFile, join(control.root, 'audit.jsonl'))
  assert.equal(control.socketPath, join(control.root, 'control.sock'))
  assert.equal(control.adminTokenFile, join(control.root, 'admin.token'))
  assert.equal(control.configFile, join(control.root, 'control.json'))
  assert.equal(control.sharedDir, join(control.root, 'shared'))
  assert.equal(control.versionsDir, join(control.root, 'shared', 'versions'))
  assert.equal(control.instancesDir, join(control.root, 'instances'))
  assert.equal(control.backupsDir, join(control.root, 'backups'))

  const instance = control.instance('u-aaa')
  assert.equal(instance.dir, join(control.instancesDir, 'u-aaa'))
  assert.equal(instance.prefix, join(instance.dir, 'prefix'))
  assert.equal(instance.dataHome, join(instance.dir, 'data'))
  assert.equal(instance.stateHome, join(instance.dir, 'state'))
  assert.equal(instance.configHome, join(instance.dir, 'config'))
  const env = {
    TOKENWORKS_INSTANCE: 'u-aaa',
    TOKENWORKS_PREFIX: instance.prefix,
    XDG_DATA_HOME: instance.dataHome,
    XDG_STATE_HOME: instance.stateHome,
    XDG_CONFIG_HOME: instance.configHome,
  }
  assert.deepEqual(instanceEnv(control, 'u-aaa'), env)
  assert.deepEqual(instance.env, env)

  // 缺省根目录；解析本身不创建任何东西。
  assert.equal(resolveControl({}).root, '/var/lib/tokenworks-control')
  const absent = join(control.root, 'not-created')
  assert.equal(resolveControl({ TOKENWORKS_CONTROL_ROOT: absent }).root, absent)
  assert.equal(existsSync(absent), false)
  assert.throws(() => control.instance('../etc'), { code: 'invalid-instance' })
  assert.throws(() => instanceEnv(control, 'U-AAA'), { code: 'invalid-instance' })
})

test('布局：实例 id 校验与 instanceIdFor 的稳定性', () => {
  for (const good of ['default', 'a', 'u-0123456789ab', 'a'.repeat(32)]) assert.equal(validateInstanceId(good), good)
  for (const bad of ['', 'A', '-x', 'a b', 'a/b', '../x', 'a'.repeat(33), null, 42, undefined]) {
    assert.throws(() => validateInstanceId(bad), { code: 'invalid-instance' })
  }
  const subject = 'https://idp.example/|user-1'
  const id = instanceIdFor(subject)
  assert.match(id, /^u-[0-9a-f]{12}$/)
  assert.equal(instanceIdFor(subject), id)
  assert.notEqual(instanceIdFor('https://idp.example/|user-2'), id)
  assert.equal(validateInstanceId(id), id)
  assert.ok(!id.includes('user-1'), '实例 id 里不能带主体的内容')
  assert.throws(() => instanceIdFor(''), { code: 'invalid-instance' })
})

// —— 注册表 ——

test('注册表：落盘、迁移表、重复创建与坏文件', () => {
  const control = controlRoot()
  let clock = 1_000
  const registry = createRegistry(control, { now: () => { clock += 10; return clock } })
  assert.deepEqual(registry.list(), [])

  const created = registry.create({
    id: 'u-aaa',
    owner: { subject: 'sub-a', userName: 'alice' },
    port: 3100,
    scheduler: { backend: 'systemd', name: 'tokenworks-runtime@u-aaa.service' },
  })
  assert.equal(created.state, 'creating')
  assert.equal(created.port, 3100)
  assert.equal(created.version, null)
  assert.equal(created.previousVersion, null)
  assert.equal(created.error, null)
  assert.equal(created.quota.maxConcurrentRuns, 2)
  assert.equal(created.scheduler.backend, 'systemd')
  assert.equal(created.createdAt, created.updatedAt)

  assert.throws(() => registry.create({ id: 'u-aaa', owner: { subject: 'sub-a' } }), { code: 'instance-exists' })
  assert.throws(() => registry.create({ id: 'Bad Id', owner: { subject: 'sub-a' } }), { code: 'invalid-instance' })
  assert.throws(() => registry.create({ id: 'u-bbb' }), { code: 'invalid-owner' })

  // 另一个注册表对象（新进程）读到同一份数据；返回的是副本。
  const other = createRegistry(control)
  assert.deepEqual(other.get('u-aaa'), created)
  const copy = registry.get('u-aaa')
  copy.port = 1
  assert.equal(registry.get('u-aaa').port, 3100)

  const document = JSON.parse(readFileSync(control.registryFile, 'utf8'))
  assert.equal(document.schemaVersion, CONTROL_SCHEMA_VERSION)
  assert.equal(document.instances.length, 1)
  assert.equal(statSync(control.registryFile).mode & 0o777, 0o600)

  // 迁移表：允许的
  assert.equal(registry.update('u-aaa', { state: 'stopped' }).state, 'stopped')
  assert.equal(registry.update('u-aaa', { state: 'stopped' }).state, 'stopped', '状态不变永远允许')
  assert.equal(registry.update('u-aaa', { state: 'starting' }).state, 'starting')
  assert.equal(registry.update('u-aaa', { state: 'running' }).state, 'running')
  assert.equal(registry.update('u-aaa', { state: 'stopping' }).state, 'stopping')
  assert.equal(registry.update('u-aaa', { state: 'failed' }).state, 'failed')
  assert.equal(registry.update('u-aaa', { state: 'starting' }).state, 'starting')
  assert.equal(registry.update('u-aaa', { state: 'stopping' }).state, 'stopping')
  assert.equal(registry.update('u-aaa', { state: 'stopped' }).state, 'stopped')
  // 迁移表：禁止的
  assert.throws(() => registry.update('u-aaa', { state: 'running' }), { code: 'invalid-transition' })
  assert.throws(() => registry.update('u-aaa', { state: 'failed' }), { code: 'invalid-transition' })
  assert.throws(() => registry.update('u-aaa', { state: 'nope' }), { code: 'invalid-state' })
  assert.throws(() => registry.update('u-zzz', { state: 'stopped' }), { code: 'no-such-instance' })
  assert.throws(() => registry.get('u-zzz'), { code: 'no-such-instance' })
  // 任何状态都能销毁，销毁之后不能再活过来。
  assert.equal(registry.update('u-aaa', { state: 'destroying' }).state, 'destroying')
  assert.throws(() => registry.update('u-aaa', { state: 'starting' }), { code: 'invalid-transition' })

  const patched = registry.update('u-aaa', { port: 3200, version: '0.3.4', lastActiveAt: 42, error: { code: 'x' } })
  assert.equal(patched.port, 3200)
  assert.equal(patched.version, '0.3.4')
  assert.equal(patched.lastActiveAt, 42)
  assert.deepEqual(patched.error, { code: 'x' })

  assert.equal(registry.findBySubject('sub-a').id, 'u-aaa')
  assert.equal(registry.findBySubject('sub-b'), null)

  registry.remove('u-aaa')
  assert.deepEqual(registry.list(), [])
  assert.throws(() => registry.remove('u-aaa'), { code: 'no-such-instance' })

  // 坏文件：宁可停摆，也不当成空表覆盖掉。
  writeFileSync(control.registryFile, '{ not json')
  assert.throws(() => registry.list(), { code: 'registry-corrupt' })
  writeFileSync(control.registryFile, JSON.stringify({ schemaVersion: 2, instances: [] }))
  assert.throws(() => registry.list(), { code: 'registry-corrupt' })
  writeFileSync(control.registryFile, JSON.stringify({ schemaVersion: 1, instances: [{ id: 'u-aaa' }] }))
  assert.throws(() => registry.list(), { code: 'registry-corrupt' })
  rmSync(control.registryFile)
  assert.deepEqual(registry.list(), [])
})

// —— 令牌校验 ——

const ISSUER = 'https://idp.example/'
const AUDIENCE = 'tokenworks-control'

function keyPair(kind) {
  return kind === 'rsa' ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ec', { namedCurve: 'P-256' })
}

function jwkOf(publicKey, kid, alg) {
  return { ...publicKey.export({ format: 'jwk' }), kid, alg, use: 'sig' }
}

function mint({ header, claims, privateKey, algorithm }) {
  const input = `${Buffer.from(JSON.stringify(header)).toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`
  const signature = algorithm === 'ES256'
    ? sign('sha256', Buffer.from(input, 'ascii'), { key: privateKey, dsaEncoding: 'ieee-p1363' })
    : sign('sha256', Buffer.from(input, 'ascii'), privateKey)
  return `${input}.${signature.toString('base64url')}`
}

function claimsFor(overrides = {}) {
  return {
    iss: ISSUER,
    aud: AUDIENCE,
    sub: 'user-1',
    exp: Math.floor(NOW / 1000) + 600,
    nbf: Math.floor(NOW / 1000) - 10,
    name: '张三',
    email: 'zhang@example.edu',
    ...overrides,
  }
}

const rsa = keyPair('rsa')
const ec = keyPair('ec')
const JWKS = { keys: [jwkOf(rsa.publicKey, 'rsa-1', 'RS256'), jwkOf(ec.publicKey, 'ec-1', 'ES256')] }

function verifier(overrides = {}) {
  return createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, jwks: JWKS, now: () => NOW, ...overrides })
}

test('令牌：RSA 与 P-256 的有效令牌都过，声明原样带出', async () => {
  for (const [algorithm, pair, kid] of [['RS256', rsa, 'rsa-1'], ['ES256', ec, 'ec-1']]) {
    const token = mint({ header: { alg: algorithm, kid }, claims: claimsFor(), privateKey: pair.privateKey, algorithm })
    const identity = await verifier().verify(token)
    assert.equal(identity.subject, 'user-1')
    assert.equal(identity.userName, '张三')
    assert.equal(identity.email, 'zhang@example.edu')
    assert.equal(identity.admin, false)
    assert.equal(identity.claims.iss, ISSUER)
  }
  // 用户名回退：没有 name 用 preferred_username，再没有用 sub。
  const fallback = mint({
    header: { alg: 'RS256', kid: 'rsa-1' },
    claims: claimsFor({ name: undefined, preferred_username: 'zhangsan', email: undefined }),
    privateKey: rsa.privateKey,
    algorithm: 'RS256',
  })
  const identity = await verifier().verify(fallback)
  assert.equal(identity.userName, 'zhangsan')
  assert.equal('email' in identity, false)
  const bare = mint({
    header: { alg: 'RS256', kid: 'rsa-1' },
    claims: claimsFor({ name: undefined, preferred_username: undefined }),
    privateKey: rsa.privateKey,
    algorithm: 'RS256',
  })
  assert.equal((await verifier().verify(bare)).userName, 'user-1')
})

test('令牌：受众、签发者、有效期、nbf、算法与签名', async () => {
  const sign1 = claims => mint({ header: { alg: 'RS256', kid: 'rsa-1' }, claims, privateKey: rsa.privateKey, algorithm: 'RS256' })
  const check = verifier()
  await assert.rejects(check.verify(sign1(claimsFor({ aud: 'someone-else' }))), { code: 'invalid-token' })
  await assert.rejects(check.verify(sign1(claimsFor({ aud: ['other', 'nobody'] }))), { code: 'invalid-token' })
  assert.equal((await check.verify(sign1(claimsFor({ aud: ['other', AUDIENCE] })))).subject, 'user-1', '数组里有受众就算数')
  await assert.rejects(check.verify(sign1(claimsFor({ iss: 'https://evil.example/' }))), { code: 'invalid-token' })
  await assert.rejects(check.verify(sign1(claimsFor({ sub: '' }))), { code: 'invalid-token' })
  await assert.rejects(check.verify(sign1(claimsFor({ exp: undefined }))), { code: 'invalid-token' })

  // 过期：超出时钟偏差才算过期。
  await assert.rejects(check.verify(sign1(claimsFor({ exp: Math.floor(NOW / 1000) - 120 }))), { code: 'token-expired' })
  const withinSkew = sign1(claimsFor({ exp: Math.floor(NOW / 1000) - 30 }))
  assert.equal((await check.verify(withinSkew)).subject, 'user-1')
  // 还没到生效时间。
  await assert.rejects(check.verify(sign1(claimsFor({ nbf: Math.floor(NOW / 1000) + 120 }))), { code: 'invalid-token' })
  assert.equal((await check.verify(sign1(claimsFor({ nbf: Math.floor(NOW / 1000) + 30 })))).subject, 'user-1')

  // alg: none（带一段假签名，也不带签名）。
  const payload = Buffer.from(JSON.stringify(claimsFor())).toString('base64url')
  const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', kid: 'rsa-1' })).toString('base64url')
  await assert.rejects(check.verify(`${noneHeader}.${payload}.${Buffer.from('x').toString('base64url')}`), { code: 'invalid-token' })
  await assert.rejects(check.verify(`${noneHeader}.${payload}.`), { code: 'invalid-token' })
  // HS256 也不认。
  const hsHeader = Buffer.from(JSON.stringify({ alg: 'HS256', kid: 'rsa-1' })).toString('base64url')
  await assert.rejects(check.verify(`${hsHeader}.${payload}.${Buffer.from('x').toString('base64url')}`), { code: 'invalid-token' })
  // 签名对不上：载荷被改。
  const [head, , signature] = sign1(claimsFor()).split('.')
  const swapped = Buffer.from(JSON.stringify(claimsFor({ sub: 'attacker' }))).toString('base64url')
  await assert.rejects(check.verify(`${head}.${swapped}.${signature}`), { code: 'invalid-token' })
  // 拿 EC 的密钥去签 RS256 的头部。
  const mismatched = mint({ header: { alg: 'RS256', kid: 'ec-1' }, claims: claimsFor(), privateKey: ec.privateKey, algorithm: 'ES256' })
  await assert.rejects(check.verify(mismatched), { code: 'invalid-token' })
  // 结构不对。
  await assert.rejects(check.verify(''), { code: 'unauthorized' })
  await assert.rejects(check.verify('a.b'), { code: 'invalid-token' })
  await assert.rejects(check.verify('a.b.c.d'), { code: 'invalid-token' })
})

test('令牌：管理员声明', async () => {
  const sign1 = claims => mint({ header: { alg: 'RS256', kid: 'rsa-1' }, claims, privateKey: rsa.privateKey, algorithm: 'RS256' })
  assert.equal((await verifier().verify(sign1(claimsFor({ tokenworks_control: 'admin' })))).admin, true)
  assert.equal((await verifier().verify(sign1(claimsFor({ tokenworks_control: 'user' })))).admin, false)
  assert.equal((await verifier().verify(sign1(claimsFor({ tokenworks_control: ['admin'] })))).admin, false, '只认字符串')
  const custom = verifier({ adminClaim: 'groups', adminValues: ['staff', 'admin'] })
  assert.equal((await custom.verify(sign1(claimsFor({ groups: 'staff' })))).admin, true)
  assert.equal((await custom.verify(sign1(claimsFor({ tokenworks_control: 'admin' })))).admin, false)
})

test('令牌：JWKS 刷新——找不到 kid 时只按 minRefreshMs 的节奏刷新', async () => {
  const stranger = keyPair('rsa')
  const good = mint({ header: { alg: 'RS256', kid: 'rsa-1' }, claims: claimsFor(), privateKey: rsa.privateKey, algorithm: 'RS256' })
  const unknown = mint({ header: { alg: 'RS256', kid: 'rotated-1' }, claims: claimsFor(), privateKey: stranger.privateKey, algorithm: 'RS256' })
  let calls = 0
  let clock = NOW
  const fetchImpl = async () => {
    calls += 1
    return { ok: true, json: async () => ({ keys: [jwkOf(rsa.publicKey, 'rsa-1', 'RS256')] }) }
  }
  const check = createTokenVerifier({
    issuer: ISSUER, audience: AUDIENCE, jwksUrl: 'https://idp.example/jwks', fetchImpl, now: () => clock, minRefreshMs: 60_000,
  })
  assert.equal((await check.verify(good)).subject, 'user-1')
  assert.equal(calls, 1, '初次加载一次')
  await assert.rejects(check.verify(unknown), { code: 'invalid-token' })
  assert.equal(calls, 2, '找不到 kid 触发恰好一次刷新')
  await assert.rejects(check.verify(unknown), { code: 'invalid-token' })
  assert.equal(calls, 2, '窗口内不再刷新')
  clock += 61_000
  await assert.rejects(check.verify(unknown), { code: 'invalid-token' })
  assert.equal(calls, 3, '过了窗口才能再刷新一次')

  // 静态 JWKS 不联网；密钥用途与算法声明对不上的密钥不用。
  const staticCheck = verifier()
  await assert.rejects(staticCheck.verify(unknown), { code: 'invalid-token' })
  const encOnly = createTokenVerifier({
    issuer: ISSUER, audience: AUDIENCE, now: () => NOW,
    jwks: { keys: [{ ...jwkOf(rsa.publicKey, 'rsa-1', 'RS256'), use: 'enc' }] },
  })
  await assert.rejects(encOnly.verify(good), { code: 'invalid-token' })
  // 取不到 JWKS 也只是这张令牌无效。
  const broken = createTokenVerifier({
    issuer: ISSUER, audience: AUDIENCE, jwksUrl: 'https://idp.example/jwks', now: () => NOW,
    fetchImpl: async () => { throw new Error('connect ECONNREFUSED') },
  })
  await assert.rejects(broken.verify(good), { code: 'invalid-token' })
  // 构造器要 issuer/audience 与密钥来源。
  assert.throws(() => createTokenVerifier({ audience: AUDIENCE, jwks: JWKS }), TypeError)
  assert.throws(() => createTokenVerifier({ issuer: ISSUER, jwks: JWKS }), TypeError)
  assert.throws(() => createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE }), TypeError)
})

test('令牌：AuthError 的形状', () => {
  const error = new AuthError('token-expired', '令牌已过期', { exp: 1 })
  assert.ok(error instanceof Error)
  assert.equal(error.name, 'AuthError')
  assert.equal(error.code, 'token-expired')
  assert.deepEqual(error.details, { exp: 1 })
  assert.deepEqual(new AuthError('invalid-token', 'x').details, {})
})

// —— 调度后端 ——

const DRAFT = { id: 'u-aaa', owner: { subject: 'sub-a', userName: 'alice' }, port: 3100, quota: { maxConcurrentRuns: 3 } }

test('调度后端 process：argv、环境变量、status 解析与非零退出', () => {
  const control = controlRoot()
  const launcher = join(control.instance('u-aaa').prefix, 'current', 'bin', 'tokenworks')
  const { calls, exec } = recorder([
    { status: 0, stdout: '已就绪 https://127.0.0.1:3100/?token=secret', stderr: '' },
    { status: 0 },
    { status: 2, stdout: JSON.stringify({ ok: true, running: false }), stderr: '' },
    { status: 1, stderr: '启动失败\n' },
    { status: 0, stdout: JSON.stringify({ ok: true, running: true }), stderr: '' },
  ])
  const scheduler = createScheduler({ backend: 'process', control, exec })
  assert.equal(scheduler.name, 'process')
  assert.deepEqual(scheduler.describe(DRAFT), { backend: 'process', name: launcher })

  const started = scheduler.start(DRAFT)
  assert.deepEqual(started, { ok: true, detail: '' })
  assert.ok(!started.detail.includes('secret'), 'detail 里不能有启动地址（带 token）')
  assert.equal(calls[0].command, launcher)
  assert.deepEqual(calls[0].args, ['start'])
  assert.deepEqual(calls[0].options.env, instanceEnv(control, 'u-aaa'))

  assert.deepEqual(scheduler.stop(DRAFT), { ok: true, detail: '' })
  assert.deepEqual(calls[1].args, ['stop'])

  assert.deepEqual(scheduler.status(DRAFT), { state: 'stopped', detail: '退出码 2' })
  assert.deepEqual(calls[2].args, ['status', '--json'])

  assert.deepEqual(scheduler.start(DRAFT), { ok: false, detail: '启动失败' })
  assert.deepEqual(scheduler.status(DRAFT), { state: 'running', detail: '' })
  assert.deepEqual(scheduler.destroy(DRAFT), { ok: true, detail: '' }, 'process 的 destroy 就是 stop')
  assert.deepEqual(calls[5].args, ['stop'])

  const garbage = createScheduler({ backend: 'process', control, exec: () => ({ status: 0, stdout: '未运行。', stderr: '' }) })
  assert.equal(garbage.status(DRAFT).state, 'unknown')
  const broken = createScheduler({
    backend: 'process',
    control,
    exec: () => ({ status: null, error: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }) }),
  })
  assert.deepEqual(broken.status(DRAFT), { state: 'unknown', detail: 'ENOENT: spawn ENOENT' })
  assert.deepEqual(broken.start(DRAFT), { ok: false, detail: 'ENOENT: spawn ENOENT' })
})

test('调度后端 systemd：单元文件、daemon-reload、状态解析与销毁', () => {
  const control = controlRoot()
  const unitDirectory = join(control.root, 'units')
  const unitPath = join(unitDirectory, 'tokenworks-runtime@u-aaa.service')
  const { calls, exec } = recorder([{ status: 0 }, { status: 0 }, { status: 0, stdout: 'active\n' }])
  const scheduler = createScheduler({ backend: 'systemd', control, exec, unitDirectory })
  assert.deepEqual(scheduler.describe(DRAFT), { backend: 'systemd', name: 'tokenworks-runtime@u-aaa.service' })

  assert.deepEqual(scheduler.start(DRAFT), { ok: true, detail: '' })
  const unit = readFileSync(unitPath, 'utf8')
  assert.equal(unit, unitFile(DRAFT, control))
  assert.match(unit, /^User=alice$/m)
  for (const [key, value] of Object.entries(instanceEnv(control, 'u-aaa'))) {
    assert.ok(unit.includes(`Environment="${key}=${value}"`), `单元里要有 ${key}`)
  }
  assert.ok(unit.includes(`ExecStart=${join(control.instance('u-aaa').prefix, 'current', 'bin', 'tokenworks')} start --foreground`))
  assert.match(unit, /^KillMode=control-group$/m)
  assert.match(unit, /^Restart=on-failure$/m)
  assert.match(unit, /^RestartPreventExitStatus=3$/m)
  assert.match(unit, /^UMask=0077$/m)
  assert.match(unit, /^NoNewPrivileges=true$/m)
  assert.match(unit, /^PrivateTmp=true$/m)
  // 512 MiB + 3 × 1 GiB；64 + 3 × 32 个线程。
  assert.match(unit, /^MemoryMax=3758096384$/m)
  assert.match(unit, /^TasksMax=160$/m)
  assert.equal(statSync(unitPath).mode & 0o777, 0o644)
  assert.deepEqual(calls.map(call => [call.command, ...call.args]), [
    ['systemctl', 'daemon-reload'],
    ['systemctl', 'start', 'tokenworks-runtime@u-aaa.service'],
  ])

  assert.deepEqual(scheduler.status(DRAFT), { state: 'running', detail: 'active' })
  assert.deepEqual(calls[2].args, ['is-active', 'tokenworks-runtime@u-aaa.service'])

  const inactive = createScheduler({ backend: 'systemd', control, exec: () => ({ status: 3, stdout: 'inactive\n', stderr: '' }), unitDirectory })
  assert.equal(inactive.status(DRAFT).state, 'stopped')
  const failed = createScheduler({ backend: 'systemd', control, exec: () => ({ status: 3, stdout: 'failed\n', stderr: '' }), unitDirectory })
  assert.equal(failed.status(DRAFT).state, 'stopped')
  const activating = createScheduler({ backend: 'systemd', control, exec: () => ({ status: 0, stdout: 'activating\n', stderr: '' }), unitDirectory })
  assert.equal(activating.status(DRAFT).state, 'unknown')

  // 销毁：停、禁用、删单元、daemon-reload。
  const destroy = recorder([{ status: 0 }, { status: 0 }, { status: 0 }])
  const destroying = createScheduler({ backend: 'systemd', control, exec: destroy.exec, unitDirectory })
  assert.deepEqual(destroying.destroy(DRAFT), { ok: true, detail: '' })
  assert.deepEqual(destroy.calls.map(call => [call.command, ...call.args]), [
    ['systemctl', 'stop', 'tokenworks-runtime@u-aaa.service'],
    ['systemctl', 'disable', 'tokenworks-runtime@u-aaa.service'],
    ['systemctl', 'daemon-reload'],
  ])
  assert.equal(existsSync(unitPath), false)

  // 单元里不能混进别的东西。
  assert.throws(() => unitFile({ ...DRAFT, owner: { subject: 's', userName: 'alice\nUser=root' } }, control), { code: 'invalid-instance' })
  assert.throws(() => unitFile({ ...DRAFT, owner: { subject: 's' } }, control), { code: 'invalid-instance' })
  assert.throws(() => unitFile({ ...DRAFT, quota: { maxConcurrentRuns: -1 } }, control), { code: 'invalid-instance' })
  assert.throws(() => createScheduler({ backend: 'k8s', control }), { code: 'invalid-backend' })
})

test('调度后端 podman：run 参数、inspect 状态与销毁', () => {
  const control = controlRoot()
  const image = 'localhost/tokenworks-runtime:latest'
  const { calls, exec } = recorder([
    { status: 0 }, { status: 0, stdout: 'true\n' }, { status: 0, stdout: 'false\n' }, { status: 0 }, { status: 1, stderr: 'no such container' },
  ])
  const scheduler = createScheduler({ backend: 'podman', control, exec })
  assert.deepEqual(scheduler.describe(DRAFT), { backend: 'podman', name: 'tokenworks-u-aaa' })

  assert.deepEqual(scheduler.start(DRAFT), { ok: true, detail: '' })
  const args = calls[0].args
  assert.deepEqual(args, podmanRunArgs(DRAFT, control, image))
  assert.equal(calls[0].command, 'podman')
  assert.deepEqual(args.slice(0, 5), ['run', '-d', '--name', 'tokenworks-u-aaa', '--userns=keep-id'])
  const target = control.instance('u-aaa')
  assert.ok(args.includes(`-p`))
  assert.ok(args.includes('127.0.0.1:3100:3080'))
  assert.ok(args.includes(`${control.versionsDir}:/opt/tokenworks:ro`))
  assert.ok(args.includes(`${target.dataHome}:/data`))
  assert.ok(args.includes(`${target.stateHome}:/state`))
  assert.ok(args.includes(`${target.configHome}:/config`))
  for (const [key, value] of Object.entries({
    TOKENWORKS_INSTANCE: 'u-aaa', TOKENWORKS_PREFIX: '/opt/tokenworks', XDG_DATA_HOME: '/data', XDG_STATE_HOME: '/state', XDG_CONFIG_HOME: '/config',
  })) assert.ok(args.includes(`${key}=${value}`), `容器里要有 ${key}`)
  assert.equal(args.at(-1), image)

  assert.deepEqual(scheduler.status(DRAFT), { state: 'running', detail: 'true' })
  assert.deepEqual(calls[1].args, ['inspect', '-f', '{{.State.Running}}', 'tokenworks-u-aaa'])
  assert.deepEqual(scheduler.status(DRAFT), { state: 'stopped', detail: 'false' })
  assert.deepEqual(scheduler.stop(DRAFT), { ok: true, detail: '' })
  assert.deepEqual(calls[3].args, ['stop', 'tokenworks-u-aaa'])
  assert.deepEqual(scheduler.destroy(DRAFT), { ok: false, detail: 'no such container' })
  assert.deepEqual(calls[4].args, ['rm', '-f', 'tokenworks-u-aaa'])

  const unknown = createScheduler({ backend: 'podman', control, exec: () => ({ status: 125, stdout: '', stderr: 'no such object' }) })
  assert.equal(unknown.status(DRAFT).state, 'unknown')
  assert.throws(() => podmanRunArgs({ ...DRAFT, port: 0 }, control, image), { code: 'invalid-instance' })
  assert.throws(() => podmanRunArgs({ ...DRAFT, port: null }, control, image), { code: 'invalid-instance' })
})

// —— 任务队列 ——

test('任务队列：入队、执行、成功、失败、未知种类与落盘', async () => {
  const control = controlRoot()
  const seen = []
  const jobs = createJobs(control, {
    handlers: {
      'instance.create': async job => { seen.push(job.id); return { instanceId: job.instanceId } },
      'instance.backup': async () => { throw Object.assign(new Error('磁盘满了'), { code: 'backup-failed' }) },
      'instance.update': async () => { throw new Error('没有 code 的错误') },
    },
  })
  const queued = jobs.enqueue('instance.create', 'u-aaa', { version: '0.3.4' })
  assert.equal(queued.state, 'queued')
  assert.equal(queued.error, null)
  assert.equal(queued.result, null)
  assert.match(queued.id, /^[0-9a-f-]{36}$/)
  assert.deepEqual(jobs.get(queued.id).input, { version: '0.3.4' })
  assert.equal(jobs.get('没有这个任务'), null)
  assert.equal(jobs.list().length, 1)

  jobs.enqueue('instance.backup', 'u-aaa')
  jobs.enqueue('instance.update', 'u-bbb')
  jobs.enqueue('instance.destroy', 'u-bbb')
  jobs.start()
  await until(() => jobs.list().every(job => job.state === 'succeeded' || job.state === 'failed'), '全部任务结束')

  const byKind = Object.fromEntries(jobs.list().map(job => [job.kind, job]))
  assert.equal(byKind['instance.create'].state, 'succeeded')
  assert.deepEqual(byKind['instance.create'].result, { instanceId: 'u-aaa' })
  assert.equal(typeof byKind['instance.create'].startedAt, 'number')
  assert.equal(typeof byKind['instance.create'].finishedAt, 'number')
  assert.deepEqual(byKind['instance.backup'].error, { code: 'backup-failed', message: '磁盘满了' })
  assert.deepEqual(byKind['instance.update'].error, { code: 'failed', message: '没有 code 的错误' })
  assert.equal(byKind['instance.destroy'].error.code, 'unknown-job-kind')
  assert.deepEqual(seen, [queued.id])

  const document = JSON.parse(readFileSync(control.jobsFile, 'utf8'))
  assert.equal(document.schemaVersion, CONTROL_SCHEMA_VERSION)
  assert.equal(document.jobs.length, 4)
  assert.equal(statSync(control.jobsFile).mode & 0o777, 0o600)
  assert.equal(jobs.list({ instanceId: 'u-bbb' }).length, 2)
  assert.equal(jobs.list({ state: 'failed' }).length, 3)
  assert.equal(jobs.list({ instanceId: 'u-aaa', state: 'succeeded' }).length, 1)
  await jobs.stop()
})

test('任务队列：控制面重启后还在 running 的任务记成 control-restarted，排队任务照常跑', async () => {
  const control = controlRoot()
  writeFileSync(control.jobsFile, JSON.stringify({
    schemaVersion: 1,
    jobs: [
      { id: 'job-1', kind: 'instance.create', instanceId: 'u-aaa', input: {}, state: 'running', createdAt: 1, startedAt: 2, finishedAt: null, result: null, error: null },
      { id: 'job-2', kind: 'instance.create', instanceId: 'u-aaa', input: {}, state: 'queued', createdAt: 3, startedAt: null, finishedAt: null, result: null, error: null },
    ],
  }))
  const jobs = createJobs(control, { handlers: { 'instance.create': async () => ({ ok: true }) } })
  jobs.start()
  await until(() => jobs.get('job-2').state === 'succeeded', '排队的任务跑完')
  assert.equal(jobs.get('job-1').state, 'failed')
  assert.deepEqual(jobs.get('job-1').error, { code: 'control-restarted', message: '控制面重启时这个任务还在运行' })
  await jobs.stop()

  // 坏文件不装成空表。
  writeFileSync(control.jobsFile, 'nope')
  assert.throws(() => createJobs(control, { handlers: {} }), { code: 'jobs-corrupt' })
  // persist: false 不落盘。
  const memory = createJobs(control, { handlers: {}, persist: false })
  memory.enqueue('instance.create', 'u-aaa')
  assert.equal(existsSync(control.jobsFile), true, '坏文件还在，但 persist:false 的队列不读也不写')
  assert.equal(memory.list().length, 1)
})

test('任务队列：同时最多跑 concurrency 个，stop 等在跑的任务收尾', async () => {
  const control = controlRoot()
  const gates = [deferred(), deferred(), deferred()]
  const jobs = createJobs(control, {
    concurrency: 2,
    handlers: { 'instance.backup': async job => { await gates[job.input.index].promise; return job.input.index } },
  })
  for (const index of [0, 1, 2]) jobs.enqueue('instance.backup', 'u-aaa', { index })
  jobs.start()
  await until(() => jobs.list({ state: 'running' }).length === 2, '两个任务进入 running')
  assert.equal(jobs.list({ state: 'queued' }).length, 1, '第三个还在排队')
  gates[0].resolve()
  gates[1].resolve()
  await until(() => jobs.list({ state: 'queued' }).length === 0, '第三个任务开始')
  gates[2].resolve()
  await until(() => jobs.list().every(job => job.state === 'succeeded'), '全部完成')
  assert.deepEqual(jobs.list().map(job => job.result), [0, 1, 2])
  await jobs.stop()

  const gate = deferred()
  const slow = createJobs(control, { handlers: { 'instance.backup': async () => { await gate.promise; return 'done' } } })
  const job = slow.enqueue('instance.backup', 'u-aaa')
  slow.start()
  await until(() => slow.get(job.id).state === 'running', '任务进入 running')
  let settled = false
  const stopped = slow.stop().then(() => { settled = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false, '在跑的任务没收尾，stop 不返回')
  gate.resolve()
  await stopped
  assert.equal(slow.get(job.id).state, 'succeeded')
})

// —— 备份 ——

test('备份：打包、列表与恢复往返', async () => {
  const control = controlRoot()
  const target = seedInstance(control, 'u-aaa')
  writeFileSync(join(target.dataHome, 'profile.json'), '{"v":1}')
  mkdirSync(join(target.stateHome, 'api'), { recursive: true })
  writeFileSync(join(target.stateHome, 'api', 'audit.jsonl'), 'line\n')
  writeFileSync(join(target.stateHome, 'runtime.log'), 'log\n')
  writeFileSync(join(target.stateHome, 'api.sock'), '')
  writeFileSync(join(target.stateHome, 'runtime.log.1'), 'old\n')
  writeFileSync(join(target.configHome, 'runtime.json'), '{"port":3100}')

  const backup = createBackup(control, { now: () => Date.UTC(2026, 11, 20, 10, 15, 0) })
  const created = await backup.create({ id: 'u-aaa' })
  assert.equal(basename(created.file), 'u-aaa-20261220T101500Z.tar.zst')
  assert.equal(dirname(created.file), control.backupsDir)
  assert.ok(created.bytes > 0)
  assert.match(created.sha256, /^[a-f0-9]{64}$/)
  assert.equal(readFileSync(`${created.file}.sha256`, 'utf8'), `${created.sha256}  u-aaa-20261220T101500Z.tar.zst\n`)

  const listing = spawnSync('tar', ['--zstd', '-tf', created.file], { encoding: 'utf8' }).stdout
  assert.ok(listing.includes('data/profile.json'))
  assert.ok(!listing.includes('api.sock'), 'socket 不进归档')
  assert.ok(!listing.includes('runtime.log.1'), '轮转过的日志不进归档')

  const listed = backup.list('u-aaa')
  assert.equal(listed.length, 1)
  assert.deepEqual(listed[0], { file: created.file, bytes: created.bytes, sha256: created.sha256, createdAt: listed[0].createdAt })
  assert.equal(typeof listed[0].createdAt, 'number')
  assert.deepEqual(backup.list('u-bbb'), [])

  writeFileSync(join(target.dataHome, 'profile.json'), '{"v":2}')
  rmSync(join(target.stateHome, 'api', 'audit.jsonl'))
  const restored = await backup.restore({ id: 'u-aaa' }, created.file)
  assert.ok(restored.files >= 4)
  assert.equal(readFileSync(join(target.dataHome, 'profile.json'), 'utf8'), '{"v":1}')
  assert.equal(readFileSync(join(target.stateHome, 'api', 'audit.jsonl'), 'utf8'), 'line\n')
  assert.equal(readFileSync(join(target.configHome, 'runtime.json'), 'utf8'), '{"port":3100}')
  assert.deepEqual(readdirSync(target.dir).filter(name => name.endsWith('.old') || name.startsWith('.restore-')), [])
})

test('备份：校验文件对不上、文件不在备份目录里就拒绝恢复', async () => {
  const control = controlRoot()
  const target = seedInstance(control, 'u-aaa')
  writeFileSync(join(target.dataHome, 'profile.json'), 'old')
  const backup = createBackup(control)
  const created = await backup.create({ id: 'u-aaa' })

  writeFileSync(`${created.file}.sha256`, `${'0'.repeat(64)}  ${basename(created.file)}\n`)
  await assert.rejects(backup.restore({ id: 'u-aaa' }, created.file), { code: 'backup-corrupt' })
  assert.equal(readFileSync(join(target.dataHome, 'profile.json'), 'utf8'), 'old', '被拒绝的恢复不动数据')

  rmSync(`${created.file}.sha256`)
  await assert.rejects(backup.restore({ id: 'u-aaa' }, created.file), { code: 'backup-corrupt' })

  writeFileSync(join(control.root, 'outside.tar.zst'), readFileSync(created.file))
  await assert.rejects(backup.restore({ id: 'u-aaa' }, '../outside.tar.zst'), { code: 'no-such-backup' })
  await assert.rejects(backup.restore({ id: 'u-aaa' }, '没有这个文件.tar.zst'), { code: 'no-such-backup' })
  assert.deepEqual(backup.list('u-aaa'), [], '没有校验文件的归档不列出来')
})

test('备份：换目录中途失败时把旧目录挪回来', async () => {
  const control = controlRoot()
  const target = seedInstance(control, 'u-aaa')
  writeFileSync(join(target.dataHome, 'profile.json'), 'old')
  writeFileSync(join(target.stateHome, 'runtime.log'), 'old-log')
  writeFileSync(join(target.configHome, 'runtime.json'), 'old-config')
  const backup = createBackup(control)
  const created = await backup.create({ id: 'u-aaa' })
  writeFileSync(join(target.dataHome, 'profile.json'), 'new')
  writeFileSync(join(target.stateHome, 'runtime.log'), 'new-log')

  const failing = createBackup(control, {
    renameImpl: async (from, to) => {
      if (from.includes('.restore-') && basename(from) === 'config') throw new Error('磁盘坏了')
      return rename(from, to)
    },
  })
  await assert.rejects(failing.restore({ id: 'u-aaa' }, created.file), /磁盘坏了/)
  assert.equal(readFileSync(join(target.dataHome, 'profile.json'), 'utf8'), 'new')
  assert.equal(readFileSync(join(target.stateHome, 'runtime.log'), 'utf8'), 'new-log')
  assert.equal(readFileSync(join(target.configHome, 'runtime.json'), 'utf8'), 'old-config')
  assert.deepEqual(readdirSync(target.dir).filter(name => name.endsWith('.old') || name.startsWith('.restore-')), [])

  // 故障只出现在一次调用里：换回去之后还能正常恢复。
  const restored = await backup.restore({ id: 'u-aaa' }, created.file)
  assert.ok(restored.files > 0)
  assert.equal(readFileSync(join(target.dataHome, 'profile.json'), 'utf8'), 'old')
})

// —— 闲置回收 ——

function idleFixture() {
  const control = controlRoot()
  const idleTarget = seedInstance(control, 'u-idle')
  const busyTarget = seedInstance(control, 'u-busy')
  seedInstance(control, 'u-unknown')
  mkdirSync(join(idleTarget.stateHome, 'api'), { recursive: true })
  writeFileSync(join(idleTarget.stateHome, 'runtime.log'), 'x')
  writeFileSync(join(idleTarget.stateHome, 'api', 'audit.jsonl'), 'y')
  mkdirSync(join(busyTarget.stateHome, 'tokenworks-runtime', 'api'), { recursive: true })
  writeFileSync(join(busyTarget.stateHome, 'tokenworks-runtime', 'api', 'audit.jsonl'), 'z')
  const touch = (file, at) => utimesSync(file, new Date(at), new Date(at))
  touch(join(idleTarget.stateHome, 'runtime.log'), NOW - 7200_000)
  touch(join(idleTarget.stateHome, 'api', 'audit.jsonl'), NOW - 3600_000)
  touch(join(busyTarget.stateHome, 'tokenworks-runtime', 'api', 'audit.jsonl'), NOW - 60_000)

  const records = [
    { id: 'u-idle', state: 'running', lastActiveAt: 0 },
    { id: 'u-busy', state: 'running', lastActiveAt: 0 },
    { id: 'u-unknown', state: 'running', lastActiveAt: 0 },
    { id: 'u-stopped', state: 'stopped', lastActiveAt: 0 },
  ]
  const updates = []
  const stops = []
  const events = []
  const registry = {
    list: () => records.map(record => ({ ...record })),
    update: (id, patch) => {
      const record = records.find(entry => entry.id === id)
      updates.push([id, patch.state ?? null])
      Object.assign(record, patch)
      return { ...record }
    },
  }
  return {
    control,
    records,
    updates,
    stops,
    events,
    registry,
    scheduler: { stop: instance => { stops.push(instance.id); return { ok: true, detail: '' } } },
    audit: { write: async (event, fields) => { events.push({ event, fields }) } },
  }
}

test('闲置回收：lastActive 取最新的痕迹，reclaim 只停真正闲置的实例', async () => {
  const fixture = idleFixture()
  const idle = createIdle(fixture.control, { ...fixture, now: () => NOW })
  assert.equal(await idle.lastActive({ id: 'u-idle' }), NOW - 3600_000)
  assert.equal(await idle.lastActive({ id: 'u-busy' }), NOW - 60_000)
  assert.equal(await idle.lastActive({ id: 'u-unknown' }), null)

  const result = await idle.reclaim({ idleSeconds: 1800 })
  assert.equal(result.checked, 3, '只看 running 的')
  assert.deepEqual(result.stopped, ['u-idle'])
  assert.deepEqual(result.failed, [])
  assert.deepEqual(fixture.stops, ['u-idle'])
  assert.deepEqual(fixture.updates, [['u-idle', 'stopping'], ['u-idle', 'stopped']])
  assert.equal(fixture.records.find(record => record.id === 'u-idle').lastActiveAt, NOW - 3600_000)
  assert.deepEqual(fixture.events, [{
    event: 'control.idle-reclaimed',
    fields: { instanceId: 'u-idle', idleSeconds: 1800, lastActiveAt: NOW - 3600_000 },
  }])
  assert.equal(fixture.records.find(record => record.id === 'u-busy').state, 'running')
  assert.equal(fixture.records.find(record => record.id === 'u-unknown').state, 'running')

  await assert.rejects(idle.reclaim({ idleSeconds: 0 }), { code: 'invalid-idle-seconds' })
  await assert.rejects(idle.reclaim({}), { code: 'invalid-idle-seconds' })
})

test('闲置回收：停不掉的实例保持原状并记进 failed', async () => {
  const fixture = idleFixture()
  const idle = createIdle(fixture.control, {
    registry: fixture.registry,
    audit: fixture.audit,
    now: () => NOW,
    scheduler: { stop: () => ({ ok: false, detail: 'systemctl 失败' }) },
  })
  const result = await idle.reclaim({ idleSeconds: 1800 })
  assert.deepEqual(result.stopped, [])
  assert.deepEqual(result.failed, [{ id: 'u-idle', detail: 'systemctl 失败' }])
  assert.deepEqual(fixture.updates, [])
  assert.deepEqual(fixture.events, [])
  assert.equal(fixture.records.find(record => record.id === 'u-idle').state, 'running')
})

// —— 版本库 ——

const BASE_URL = 'https://example.test/tokenworks'

function publisherFor(rawPublicKey) {
  return { schemaVersion: 1, baseURL: BASE_URL, distribution: 'tokenworks-runtime', channel: 'stable', publicKey: rawPublicKey, backupPublicKey: null }
}

function signingKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return { privateKey, raw: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64') }
}

/** 一个最小的版本目录：bin/tokenworks + share/manifest.json（清单逐文件登记）。 */
function buildPackage(root, version) {
  const tree = join(root, `tree-${version}`)
  mkdirSync(join(tree, 'bin'), { recursive: true })
  mkdirSync(join(tree, 'share'), { recursive: true })
  const launcher = `#!/bin/sh\necho tokenworks ${version}\n`
  writeFileSync(join(tree, 'bin', 'tokenworks'), launcher)
  const files = [{
    path: 'bin/tokenworks',
    bytes: Buffer.byteLength(launcher),
    sha256: createHash('sha256').update(launcher).digest('hex'),
  }]
  writeFileSync(join(tree, 'share', 'manifest.json'), JSON.stringify({ schemaVersion: 1, version, target: 'runtime-linux-x64', files }, null, 2))
  const fileName = `tokenworks-runtime-${version}-linux-x64.tar.zst`
  const archive = join(root, fileName)
  const packed = spawnSync('tar', ['--zstd', '-cf', archive, '-C', tree, '.'], { encoding: 'utf8' })
  assert.equal(packed.status, 0, packed.stderr)
  const bytes = readFileSync(archive)
  return { archive, fileName, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
}

function signManifest(root, publisher, version, pkg, privateKey, { expiresAt = new Date(NOW + 3600_000).toISOString() } = {}) {
  const manifest = {
    schemaVersion: 1,
    distribution: publisher.distribution,
    channel: publisher.channel,
    target: 'runtime-linux-x64',
    version,
    expiresAt,
    artifacts: [{
      flavor: 'tarball',
      shell: 'runtime',
      fileName: pkg.fileName,
      bytes: pkg.bytes,
      sha256: pkg.sha256,
      url: `${publisher.baseURL}/${publisher.channel}/${version}/${pkg.fileName}`,
    }],
  }
  const body = Buffer.from(JSON.stringify(manifest))
  const manifestFile = join(root, `latest-${version}.json`)
  writeFileSync(manifestFile, body)
  writeFileSync(`${manifestFile}.sig`, sign(null, body, privateKey).toString('base64'))
  return { manifestFile, signatureFile: `${manifestFile}.sig`, body }
}

test('版本库：导入签名包；被改的归档、重复版本、降级、过期清单与陌生签名都拒绝', async () => {
  const control = controlRoot()
  const { privateKey, raw } = signingKeys()
  const publisher = publisherFor(raw)
  const versions = createVersions(control, { publisher, now: () => NOW })
  assert.deepEqual(versions.list(), [])

  const pkg = buildPackage(control.root, '0.3.4')
  const signed = signManifest(control.root, publisher, '0.3.4', pkg, privateKey)
  assert.deepEqual(await versions.import({ archive: pkg.archive, manifest: signed.manifestFile, signature: signed.signatureFile }), { version: '0.3.4' })
  assert.ok(existsSync(join(control.versionsDir, '0.3.4', 'bin', 'tokenworks')))
  assert.equal(readFileSync(join(control.versionsDir, '0.3.4', 'share', 'manifest.json'), 'utf8').includes('0.3.4'), true)
  const listed = versions.list()
  assert.equal(listed.length, 1)
  assert.equal(listed[0].version, '0.3.4')
  assert.equal(listed[0].path, join(control.versionsDir, '0.3.4'))
  assert.equal(listed[0].sha256, pkg.sha256)
  assert.equal(listed[0].importedAt, NOW)
  assert.equal(versions.path('0.3.4'), join(control.versionsDir, '0.3.4'))

  await assert.rejects(
    versions.import({ archive: pkg.archive, manifest: signed.manifestFile, signature: signed.signatureFile }),
    { code: 'version-exists' },
  )

  // 归档被改（大小不变，内容变了）：签名清单说的是另一份文件。
  const tampered = buildPackage(control.root, '0.3.5')
  const tamperedSigned = signManifest(control.root, publisher, '0.3.5', tampered, privateKey)
  const bytes = readFileSync(tampered.archive)
  bytes[bytes.length - 1] ^= 0xff
  writeFileSync(tampered.archive, bytes)
  await assert.rejects(
    versions.import({ archive: tampered.archive, manifest: tamperedSigned.manifestFile, signature: tamperedSigned.signatureFile }),
    { code: 'invalid-artifact' },
  )
  assert.equal(existsSync(join(control.versionsDir, '0.3.5')), false, '被拒绝的导入不留半截目录')

  const stranger = signingKeys()
  const foreign = buildPackage(control.root, '0.3.6')
  const foreignSigned = signManifest(control.root, publisher, '0.3.6', foreign, stranger.privateKey)
  await assert.rejects(
    versions.import({ archive: foreign.archive, manifest: foreignSigned.manifestFile, signature: foreignSigned.signatureFile }),
    { code: 'invalid-signature' },
  )

  const older = buildPackage(control.root, '0.3.3')
  const olderSigned = signManifest(control.root, publisher, '0.3.3', older, privateKey)
  await assert.rejects(
    versions.import({ archive: older.archive, manifest: olderSigned.manifestFile, signature: olderSigned.signatureFile }),
    { code: 'rollback' },
  )

  const stale = buildPackage(control.root, '0.3.7')
  const staleSigned = signManifest(control.root, publisher, '0.3.7', stale, privateKey, { expiresAt: new Date(NOW - 1000).toISOString() })
  await assert.rejects(
    versions.import({ archive: stale.archive, manifest: staleSigned.manifestFile, signature: staleSigned.signatureFile }),
    { code: 'expired' },
  )

  // 包内的清单与树对不上：解完也退回。
  const broken = buildPackage(control.root, '0.3.8')
  const brokenSigned = signManifest(control.root, publisher, '0.3.8', broken, privateKey)
  rmSync(join(control.root, 'tree-0.3.8', 'bin', 'tokenworks'))
  writeFileSync(join(control.root, 'tree-0.3.8', 'bin', 'tokenworks'), '被改过的启动器\n')
  const repacked = spawnSync('tar', ['--zstd', '-cf', broken.archive, '-C', join(control.root, 'tree-0.3.8'), '.'], { encoding: 'utf8' })
  assert.equal(repacked.status, 0, repacked.stderr)
  const repackedBytes = readFileSync(broken.archive)
  const repackedSigned = signManifest(control.root, publisher, '0.3.8', {
    ...broken, bytes: repackedBytes.length, sha256: createHash('sha256').update(repackedBytes).digest('hex'),
  }, privateKey)
  await assert.rejects(
    versions.import({ archive: broken.archive, manifest: repackedSigned.manifestFile, signature: repackedSigned.signatureFile }),
    { code: 'package-invalid' },
  )
  assert.equal(existsSync(join(control.versionsDir, '0.3.8')), false)

  // 清单与签名也可以是地址。
  const fetched = buildPackage(control.root, '0.3.9')
  const fetchedSigned = signManifest(control.root, publisher, '0.3.9', fetched, privateKey)
  const downloaded = createVersions(control, {
    publisher,
    now: () => NOW,
    fetchImpl: async url => ({
      ok: true,
      arrayBuffer: async () => (url.endsWith('.sig') ? readFileSync(fetchedSigned.signatureFile) : fetchedSigned.body),
    }),
  })
  assert.deepEqual(await downloaded.import({
    archive: fetched.archive,
    manifest: `${BASE_URL}/stable/latest-runtime-linux-x64.json`,
    signature: `${BASE_URL}/stable/latest-runtime-linux-x64.json.sig`,
  }), { version: '0.3.9' })
  assert.deepEqual(versions.list().map(entry => entry.version), ['0.3.4', '0.3.9'])
})

test('版本库：activate 与 rollback 只换符号链接，并记进注册表', async () => {
  const control = controlRoot()
  const { privateKey, raw } = signingKeys()
  const publisher = publisherFor(raw)
  const registry = createRegistry(control)
  const instance = registry.create({ id: 'u-aaa', owner: { subject: 'sub-a', userName: 'alice' } })
  const versions = createVersions(control, { publisher, registry, now: () => NOW })
  for (const version of ['0.3.4', '0.3.5']) {
    const pkg = buildPackage(control.root, version)
    const signed = signManifest(control.root, publisher, version, pkg, privateKey)
    await versions.import({ archive: pkg.archive, manifest: signed.manifestFile, signature: signed.signatureFile })
  }
  const current = join(control.instance('u-aaa').prefix, 'current')

  assert.deepEqual(versions.activate(instance, '0.3.4'), { previous: null })
  assert.equal(readlinkSync(current), join(control.versionsDir, '0.3.4'))
  assert.equal(registry.get('u-aaa').version, '0.3.4')
  assert.equal(registry.get('u-aaa').previousVersion, null)

  assert.deepEqual(versions.activate(registry.get('u-aaa'), '0.3.5'), { previous: '0.3.4' })
  assert.equal(readlinkSync(current), join(control.versionsDir, '0.3.5'))
  assert.equal(registry.get('u-aaa').version, '0.3.5')
  assert.equal(registry.get('u-aaa').previousVersion, '0.3.4')

  assert.deepEqual(versions.rollback(registry.get('u-aaa')), { version: '0.3.4' })
  assert.equal(readlinkSync(current), join(control.versionsDir, '0.3.4'))
  assert.equal(registry.get('u-aaa').version, '0.3.4')
  assert.equal(registry.get('u-aaa').previousVersion, null)
  assert.throws(() => versions.rollback(registry.get('u-aaa')), { code: 'no-previous-version' })

  assert.throws(() => versions.activate(instance, '9.9.9'), { code: 'no-such-version' })
  assert.throws(() => versions.path('../etc'), { code: 'invalid-version' })
  assert.throws(() => versions.path(''), { code: 'invalid-version' })
  // 换链接不留临时文件。
  assert.deepEqual(readdirSync(dirname(current)).filter(name => name.includes('.tmp')), [])
})
