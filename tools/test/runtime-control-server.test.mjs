// 控制面 HTTP 门面（/control/v1）与 tokenworks-control 命令行。
// 用真正的 createControlServer、注册表与作业队列跑在临时目录的 Unix 套接字上；调度器、备份、空闲回收、
// 版本是记录调用的替身（控制面只通过这几个接口碰实例，替身足以把路由与状态机测透）。
// serve 那一条用子进程把真正的模块全装起来跑一遍。
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createSign, generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setOutput } from '../../edition/runtime/cli/lib/output.mjs'
import { createTokenVerifier } from '../../edition/runtime/control/auth.mjs'
import { main } from '../../edition/runtime/control/cli.mjs'
import { createJobs } from '../../edition/runtime/control/jobs.mjs'
import { instanceIdFor, resolveControl } from '../../edition/runtime/control/layout.mjs'
import { createRegistry } from '../../edition/runtime/control/registry.mjs'
import { createControlServer, createJobHandlers } from '../../edition/runtime/control/server.mjs'

const BASE = '/control/v1'
const ADMIN_TOKEN = 'admin-token-0123456789abcdef0123456789abcdef'
const ALICE = { token: 'alice-token-0000000000000001', subject: 'alice-subject', userName: 'alice' }
const BOB = { token: 'bob-token-00000000000000002', subject: 'bob-subject', userName: 'bob' }
const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms) })
const base64url = value => Buffer.from(value).toString('base64url')
/** 注册表对未知编号抛 no-such-instance；断言「实例没了」时用它。 */
const getOrNull = (registry, id) => {
  try {
    return registry.get(id)
  } catch (error) {
    if (error?.code === 'no-such-instance') return null
    throw error
  }
}

/** 替身校验器：认识的令牌映射到主体，不认识的交给真正的校验器去拒绝（它抛 AuthError）。 */
function stubVerifier() {
  const real = createTokenVerifier({ issuer: 'https://issuer.invalid', audience: 'tokenworks-control', jwks: { keys: [] } })
  const users = new Map([[ALICE.token, ALICE], [BOB.token, BOB]])
  return {
    verify: async token => {
      const user = users.get(token)
      if (user === undefined) return real.verify(token)
      return { subject: user.subject, userName: user.userName, email: `${user.userName}@example.edu`, admin: false, claims: { sub: user.subject } }
    },
  }
}

function stubVersions(registry, { empty = false } = {}) {
  const list = empty ? [] : [
    { version: '1.2.2', path: '/versions/1.2.2', importedAt: 1_700_000_000_000, sha256: 'a'.repeat(64) },
    { version: '1.2.3', path: '/versions/1.2.3', importedAt: 1_700_000_100_000, sha256: 'b'.repeat(64) },
  ]
  const calls = []
  return {
    calls,
    list: () => list,
    activate: (instance, version) => {
      calls.push(['activate', instance.id, version])
      const previous = registry.get(instance.id)?.version ?? null
      registry.update(instance.id, { version, previousVersion: previous })
      return { previous }
    },
    rollback: instance => {
      const current = registry.get(instance.id)
      calls.push(['rollback', instance.id, current.previousVersion])
      registry.update(instance.id, { version: current.previousVersion, previousVersion: null })
      return { version: current.previousVersion }
    },
    path: version => `/versions/${version}`,
  }
}

async function harness({ now = () => Date.now(), verifier = stubVerifier(), emptyVersions = false, healthTimeoutMs = 50, healthIntervalMs = 5 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tw-control-'))
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const control = resolveControl({ TOKENWORKS_CONTROL_ROOT: root })
  const registry = createRegistry(control)
  const auditLines = []
  const audit = {
    write: (event, fields = {}) => {
      auditLines.push({ event, ...fields })
      return Promise.resolve()
    },
  }
  const schedulerCalls = []
  const scheduler = {
    statusState: 'running',
    startOk: true,
    describe: instance => {
      schedulerCalls.push(['describe', instance.id])
      return { backend: 'stub', name: `stub-${instance.id}` }
    },
    start: instance => {
      schedulerCalls.push(['start', instance.id])
      return { ok: scheduler.startOk, detail: scheduler.startOk ? 'started' : 'boom' }
    },
    stop: instance => {
      schedulerCalls.push(['stop', instance.id])
      return { ok: true, detail: 'stopped' }
    },
    status: instance => {
      schedulerCalls.push(['status', instance.id])
      return { state: scheduler.statusState, detail: '' }
    },
    destroy: instance => {
      schedulerCalls.push(['destroy', instance.id])
      return { ok: true, detail: 'destroyed' }
    },
  }
  const backupCalls = []
  const backupFiles = []
  const backup = {
    create: async instance => {
      backupCalls.push(['create', instance.id])
      const entry = { file: `${instance.id}-20260101T000000Z.tar.zst`, bytes: 1234, sha256: 'c'.repeat(64), createdAt: 1_700_000_000_000 }
      backupFiles.push(entry)
      return { file: entry.file, bytes: entry.bytes, sha256: entry.sha256 }
    },
    list: async id => backupFiles.filter(entry => entry.file.startsWith(`${id}-`)),
    restore: async (instance, file) => {
      backupCalls.push(['restore', instance.id, file])
      return { files: 3 }
    },
  }
  const idleCalls = []
  const idle = {
    lastActive: async () => null,
    reclaim: async ({ idleSeconds }) => {
      idleCalls.push(['reclaim', idleSeconds])
      return { checked: 2, stopped: ['u-000000000001'] }
    },
  }
  const versions = stubVersions(registry, { empty: emptyVersions })
  const jobs = createJobs(control, {
    handlers: createJobHandlers({ control, registry, scheduler, backup, versions, audit, healthTimeoutMs, healthIntervalMs }),
  })
  const server = await createControlServer({
    control, registry, scheduler, jobs, backup, idle, versions, verifier, adminToken: ADMIN_TOKEN, audit, now,
  })
  jobs.start()

  const api = (method, path, { token, authorization, body, raw } = {}) => new Promise((resolve, reject) => {
    const payload = raw !== undefined ? Buffer.from(raw, 'utf8') : body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8')
    const req = http.request({
      socketPath: control.socketPath,
      method,
      path,
      headers: {
        ...(authorization !== undefined ? { authorization } : token === undefined ? {} : { authorization: `Bearer ${token}` }),
        ...(payload === null ? {} : { 'content-type': 'application/json', 'content-length': String(payload.length) }),
      },
    }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch { /* 不是 JSON：调用方自己看 text */ }
        resolve({ status: res.statusCode, headers: res.headers, json, text })
      })
    })
    req.on('error', reject)
    if (payload !== null) req.write(payload)
    req.end()
  })

  return {
    root, control, registry, jobs, scheduler, schedulerCalls, backup, backupCalls, idle, idleCalls, versions,
    auditLines, server, api,
    close: async () => {
      await server.close()
      await jobs.stop()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

/** 等一个作业落到终态。 */
async function settle(jobs, id) {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const job = jobs.get(id)
    if (job !== null && job !== undefined && (job.state === 'succeeded' || job.state === 'failed')) return job
    await sleep(5)
  }
  throw new Error(`作业 ${id} 没有在预期时间内结束`)
}

/** 走接口给某个调用者建好实例并等创建作业跑完，返回实例编号。 */
async function ensureInstance(h, token) {
  const response = await h.api('POST', `${BASE}/instances`, { token })
  assert.equal(response.status, 202, response.text)
  const job = await settle(h.jobs, response.json.job.id)
  assert.equal(job.state, 'succeeded', JSON.stringify(job.error))
  return response.json.instance.id
}

function captureOutput() {
  const chunks = []
  const stream = { write: chunk => { chunks.push(String(chunk)); return true } }
  return { text: () => chunks.join(''), install: () => setOutput({ out: stream, err: stream }) }
}

test('没有令牌、令牌头写错、不认识的令牌都是 401；管理员令牌走常时间比较', async t => {
  const h = await harness()
  t.after(() => h.close())

  const missing = await h.api('GET', `${BASE}/health`)
  assert.equal(missing.status, 401)
  assert.equal(missing.json.ok, false)
  assert.equal(missing.json.error.code, 'unauthorized')
  assert.equal(missing.json.error.retryable, false)
  assert.deepEqual(missing.json.error.details, {})
  assert.equal(missing.headers['x-control-api-version'], '1')
  assert.equal(missing.headers['cache-control'], 'no-store')

  for (const authorization of ['Basic dXNlcjpwYXNz', 'Bearer', `Bearer ${ADMIN_TOKEN} extra`, '']) {
    const malformed = await h.api('GET', `${BASE}/health`, { authorization })
    assert.equal(malformed.status, 401, authorization)
    assert.equal(malformed.json.error.code, 'unauthorized')
  }

  const unknown = await h.api('GET', `${BASE}/health`, { token: 'nobody-token' })
  assert.equal(unknown.status, 401)
  assert.equal(unknown.json.error.code, 'invalid-token')

  // 管理员令牌的前缀与长度都不对：仍然是 401，且消息里不带令牌本身。
  const lookalike = await h.api('GET', `${BASE}/health`, { token: ADMIN_TOKEN.slice(0, -1) })
  assert.equal(lookalike.status, 401)
  assert.ok(!lookalike.text.includes(ADMIN_TOKEN))

  const admin = await h.api('GET', `${BASE}/health`, { token: ADMIN_TOKEN })
  assert.equal(admin.status, 200)
  assert.deepEqual(admin.json, { ok: true, apiVersion: 1, instances: 0, running: 0, queuedJobs: 0 })
  assert.equal(admin.headers['x-control-api-version'], '1')
  assert.equal(admin.headers['cache-control'], 'no-store')
})

test('真正的令牌校验器：签名有效、过期、签名不对', async t => {
  const issuer = 'https://issuer.example.edu'
  const audience = 'tokenworks-control'
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'key-1', alg: 'RS256', use: 'sig' }
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const sign = (key, claims, kid = 'key-1') => {
    const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }))
    const payload = base64url(JSON.stringify(claims))
    return `${header}.${payload}.${base64url(createSign('RSA-SHA256').update(`${header}.${payload}`).sign(key))}`
  }
  const claims = { iss: issuer, aud: audience, sub: 'carol-subject', name: 'carol', exp: Math.floor(Date.now() / 1000) + 300 }
  const h = await harness({ verifier: createTokenVerifier({ issuer, audience, jwks: { keys: [jwk] } }) })
  t.after(() => h.close())

  const accepted = await h.api('GET', `${BASE}/health`, { token: sign(privateKey, claims) })
  assert.equal(accepted.status, 200, accepted.text)

  const expired = await h.api('GET', `${BASE}/health`, { token: sign(privateKey, { ...claims, exp: Math.floor(Date.now() / 1000) - 3600 }) })
  assert.equal(expired.status, 401)
  assert.equal(expired.json.error.code, 'token-expired')

  const forged = await h.api('GET', `${BASE}/health`, { token: sign(other.privateKey, claims) })
  assert.equal(forged.status, 401)
  assert.equal(forged.json.error.code, 'invalid-token')
})

test('普通用户看不见、也动不了别人的实例（404），管理员全看得见', async t => {
  const h = await harness()
  t.after(() => h.close())
  const id = await ensureInstance(h, ALICE.token)

  const mine = await h.api('GET', `${BASE}/instances`, { token: ALICE.token })
  assert.deepEqual(mine.json.instances.map(instance => instance.id), [id])

  const bobList = await h.api('GET', `${BASE}/instances`, { token: BOB.token })
  assert.equal(bobList.status, 200)
  assert.deepEqual(bobList.json.instances, [])

  for (const [method, path] of [
    ['GET', `${BASE}/instances/${id}`],
    ['POST', `${BASE}/instances/${id}/start`],
    ['POST', `${BASE}/instances/${id}/stop`],
    ['DELETE', `${BASE}/instances/${id}`],
    ['GET', `${BASE}/instances/${id}/backups`],
    ['POST', `${BASE}/instances/${id}/backups`],
    ['POST', `${BASE}/instances/${id}/restore`],
  ]) {
    const denied = await h.api(method, path, { token: BOB.token, body: { confirm: id, file: 'x.tar.zst' } })
    assert.equal(denied.status, 404, `${method} ${path}`)
    assert.equal(denied.json.error.code, 'instance-not-found')
  }
  // 别人的实例没被动过。
  assert.equal(h.registry.get(id).state, 'stopped')
  assert.deepEqual(h.schedulerCalls.filter(call => call[0] !== 'describe'), [])

  const adminList = await h.api('GET', `${BASE}/instances`, { token: ADMIN_TOKEN })
  assert.deepEqual(adminList.json.instances.map(instance => instance.id), [id])
  const adminView = await h.api('GET', `${BASE}/instances/${id}`, { token: ADMIN_TOKEN })
  assert.equal(adminView.status, 200)
  assert.equal(adminView.json.instance.id, id)
})

test('POST /instances 只建一次，重复请求幂等；端口与配额按约定分配', async t => {
  const h = await harness()
  t.after(() => h.close())

  const first = await h.api('POST', `${BASE}/instances`, { token: ALICE.token, body: { quota: { maxConcurrentRuns: 99 } } })
  assert.equal(first.status, 202)
  assert.equal(first.json.ok, true)
  assert.equal(first.json.instance.id, instanceIdFor(ALICE.subject))
  assert.equal(first.json.instance.state, 'creating')
  assert.deepEqual(first.json.instance.owner, { subject: ALICE.subject, userName: ALICE.userName })
  assert.equal(first.json.instance.port, 3100)
  assert.deepEqual(first.json.instance.scheduler, { backend: 'stub', name: `stub-${first.json.instance.id}` })
  assert.equal(first.json.job.kind, 'instance.create')
  assert.equal(first.json.job.instanceId, first.json.instance.id)
  // 普通用户报的配额不生效。
  assert.deepEqual(first.json.instance.quota, {
    maxConcurrentRuns: 4,
    maxRunSeconds: 3600,
    maxWorkspaceBytes: 2 * 1024 ** 3,
    maxArtifactsBytes: 1024 ** 3,
  })
  const created = await settle(h.jobs, first.json.job.id)
  assert.equal(created.state, 'succeeded', JSON.stringify(created.error))

  const again = await h.api('POST', `${BASE}/instances`, { token: ALICE.token })
  assert.equal(again.status, 200)
  assert.equal(again.json.job, null)
  assert.equal(again.json.instance.id, first.json.instance.id)
  assert.equal(again.json.instance.state, 'stopped')
  assert.equal(h.registry.list().length, 1)
  assert.equal(h.auditLines.filter(line => line.event === 'control.instance-requested').length, 1)

  // 第二个实例拿下一个空闲端口；管理员的配额请求生效。
  const bob = await h.api('POST', `${BASE}/instances`, { token: BOB.token })
  assert.equal(bob.json.instance.port, 3101)
  const admin = await h.api('POST', `${BASE}/instances`, { token: ADMIN_TOKEN, body: { quota: { maxConcurrentRuns: 8, maxRunSeconds: 60 } } })
  assert.equal(admin.status, 202)
  assert.equal(admin.json.instance.port, 3102)
  assert.equal(admin.json.instance.quota.maxConcurrentRuns, 8)
  assert.equal(admin.json.instance.quota.maxRunSeconds, 60)
  assert.equal(admin.json.instance.quota.maxWorkspaceBytes, 2 * 1024 ** 3)

  const badQuota = await h.api('POST', `${BASE}/instances`, { token: ADMIN_TOKEN, body: { quota: { maxConcurrentRuns: 0 } } })
  assert.equal(badQuota.status, 400)
  assert.equal(badQuota.json.error.code, 'invalid-quota')
})

test('并发请求：同一个主体的两次创建只建一个实例，同一个实例的两次启动只起一次', async t => {
  const h = await harness()
  t.after(() => h.close())

  const created = await Promise.all([
    h.api('POST', `${BASE}/instances`, { token: ALICE.token }),
    h.api('POST', `${BASE}/instances`, { token: ALICE.token }),
  ])
  assert.deepEqual(created.map(response => response.status).sort(), [200, 202])
  assert.equal(h.registry.list().length, 1)
  const queued = created.filter(response => response.json.job !== null)
  assert.equal(queued.length, 1)
  assert.equal((await settle(h.jobs, queued[0].json.job.id)).state, 'succeeded')

  const id = created[0].json.instance.id
  const started = await Promise.all([
    h.api('POST', `${BASE}/instances/${id}/start`, { token: ALICE.token }),
    h.api('POST', `${BASE}/instances/${id}/start`, { token: ALICE.token }),
  ])
  assert.deepEqual(started.map(response => response.status).sort(), [200, 409])
  assert.equal(h.schedulerCalls.filter(call => call[0] === 'start').length, 1)
  assert.equal(h.registry.get(id).state, 'running')
})

test('创建作业：目录 0700、runtime.json、激活最新版本后落到 stopped；没有版本时 failed', async t => {
  const h = await harness()
  t.after(() => h.close())
  const id = await ensureInstance(h, ALICE.token)
  const layout = h.control.instance(id)

  for (const directory of [layout.dir, layout.prefix, layout.dataHome, layout.stateHome, layout.configHome]) {
    assert.ok(existsSync(directory), directory)
    assert.equal(statSync(directory).mode & 0o777, 0o700, directory)
  }
  assert.equal(layout.env.TOKENWORKS_INSTANCE, id)
  assert.equal(layout.env.TOKENWORKS_PREFIX, layout.prefix)
  assert.deepEqual(JSON.parse(readFileSync(join(layout.configHome, 'runtime.json'), 'utf8')), {
    port: 3100,
    host: '127.0.0.1',
    api: {
      workspaceRoots: [join(layout.dataHome, 'api-workspaces')],
      maxConcurrentRuns: 4,
      maxRunSeconds: 3600,
    },
    connector: { enabled: false },
  })
  assert.equal(statSync(join(layout.configHome, 'runtime.json')).mode & 0o777, 0o600)

  const instance = h.registry.get(id)
  assert.equal(instance.state, 'stopped')
  assert.equal(instance.version, '1.2.3')
  assert.equal(instance.error, null)
  assert.deepEqual(h.versions.calls, [['activate', id, '1.2.3']])
  assert.ok(h.auditLines.some(line => line.event === 'control.instance-created' && line.instanceId === id && line.version === '1.2.3'))

  const empty = await harness({ emptyVersions: true })
  t.after(() => empty.close())
  const response = await empty.api('POST', `${BASE}/instances`, { token: ALICE.token })
  const job = await settle(empty.jobs, response.json.job.id)
  assert.equal(job.state, 'failed')
  assert.equal(job.error.code, 'no-version')
  const failed = empty.registry.get(response.json.instance.id)
  assert.equal(failed.state, 'failed')
  assert.equal(failed.error.code, 'no-version')
})

test('启动与停止：状态迁移、409，以及调度器失败时落到 failed', async t => {
  const h = await harness()
  t.after(() => h.close())
  const id = await ensureInstance(h, ALICE.token)

  const stopFirst = await h.api('POST', `${BASE}/instances/${id}/stop`, { token: ALICE.token })
  assert.equal(stopFirst.status, 409)
  assert.equal(stopFirst.json.error.code, 'instance-not-stoppable')

  const started = await h.api('POST', `${BASE}/instances/${id}/start`, { token: ALICE.token })
  assert.equal(started.status, 200)
  assert.equal(started.json.ok, true)
  assert.equal(started.json.instance.state, 'running')
  assert.deepEqual(h.schedulerCalls.filter(call => call[0] === 'start'), [['start', id]])

  const view = await h.api('GET', `${BASE}/instances/${id}`, { token: ALICE.token })
  assert.equal(view.json.status.state, 'running')

  const again = await h.api('POST', `${BASE}/instances/${id}/start`, { token: ALICE.token })
  assert.equal(again.status, 409)
  assert.equal(again.json.error.code, 'instance-not-startable')

  const stopped = await h.api('POST', `${BASE}/instances/${id}/stop`, { token: ALICE.token })
  assert.equal(stopped.status, 200)
  assert.equal(stopped.json.instance.state, 'stopped')
  const stoppedView = await h.api('GET', `${BASE}/instances/${id}`, { token: ALICE.token })
  assert.deepEqual(stoppedView.json.status, { state: 'stopped' })
  const stopAgain = await h.api('POST', `${BASE}/instances/${id}/stop`, { token: ALICE.token })
  assert.equal(stopAgain.status, 409)
  assert.equal(stopAgain.json.error.code, 'instance-not-stoppable')

  // 调度器起不来：接口照样 200，但实例落在 failed 并带着原因；failed 可以再启动。
  h.scheduler.startOk = false
  const failed = await h.api('POST', `${BASE}/instances/${id}/start`, { token: ALICE.token })
  assert.equal(failed.status, 200)
  assert.equal(failed.json.instance.state, 'failed')
  assert.equal(failed.json.instance.error.code, 'start-failed')
  assert.equal(failed.json.instance.error.message, 'boom')
  h.scheduler.startOk = true
  const restarted = await h.api('POST', `${BASE}/instances/${id}/start`, { token: ALICE.token })
  assert.equal(restarted.json.instance.state, 'running')

  const events = h.auditLines.filter(line => line.event === 'control.instance-started' || line.event === 'control.instance-stopped')
  assert.deepEqual(events.map(line => [line.event, line.instanceId, line.ok]), [
    ['control.instance-started', id, true],
    ['control.instance-stopped', id, true],
    ['control.instance-started', id, false],
    ['control.instance-started', id, true],
  ])
})

test('删除：必须带 confirm，状态不对是 409，作业跑完后实例与目录都没了', async t => {
  const h = await harness()
  t.after(() => h.close())
  const id = await ensureInstance(h, ALICE.token)
  const dir = h.control.instance(id).dir

  const noConfirm = await h.api('DELETE', `${BASE}/instances/${id}`, { token: ALICE.token })
  assert.equal(noConfirm.status, 400)
  assert.equal(noConfirm.json.error.code, 'confirmation-required')
  const wrongConfirm = await h.api('DELETE', `${BASE}/instances/${id}`, { token: ALICE.token, body: { confirm: 'u-someone-else' } })
  assert.equal(wrongConfirm.status, 400)
  assert.equal(wrongConfirm.json.error.code, 'confirmation-required')
  assert.equal(h.registry.get(id).state, 'stopped')

  await h.api('POST', `${BASE}/instances/${id}/start`, { token: ALICE.token })
  const running = await h.api('DELETE', `${BASE}/instances/${id}`, { token: ALICE.token, body: { confirm: id } })
  assert.equal(running.status, 409)
  assert.equal(running.json.error.code, 'instance-not-destroyable')

  await h.api('POST', `${BASE}/instances/${id}/stop`, { token: ALICE.token })
  const accepted = await h.api('DELETE', `${BASE}/instances/${id}`, { token: ALICE.token, body: { confirm: id } })
  assert.equal(accepted.status, 202)
  assert.equal(accepted.json.instance.state, 'destroying')
  assert.equal(accepted.json.job.kind, 'instance.destroy')
  assert.equal(accepted.json.job.instanceId, id)
  assert.ok(h.auditLines.some(line => line.event === 'control.instance-destroy-requested' && line.instanceId === id))

  const job = await settle(h.jobs, accepted.json.job.id)
  assert.equal(job.state, 'succeeded', JSON.stringify(job.error))
  assert.equal(getOrNull(h.registry, id), null)
  assert.equal(existsSync(dir), false)
  assert.deepEqual(h.schedulerCalls.filter(call => call[0] === 'destroy'), [['destroy', id]])
  assert.ok(h.auditLines.some(line => line.event === 'control.instance-destroyed' && line.instanceId === id))
})

test('备份与恢复：列表、作业排队，以及恢复要求实例已停止', async t => {
  const h = await harness()
  t.after(() => h.close())
  const id = await ensureInstance(h, ALICE.token)

  const queued = await h.api('POST', `${BASE}/instances/${id}/backups`, { token: ALICE.token })
  assert.equal(queued.status, 202)
  assert.equal(queued.json.job.kind, 'instance.backup')
  const backedUp = await settle(h.jobs, queued.json.job.id)
  assert.equal(backedUp.state, 'succeeded', JSON.stringify(backedUp.error))
  assert.deepEqual(backedUp.result, { file: `${id}-20260101T000000Z.tar.zst`, bytes: 1234, sha256: 'c'.repeat(64) })
  assert.deepEqual(h.backupCalls, [['create', id]])

  const listed = await h.api('GET', `${BASE}/instances/${id}/backups`, { token: ALICE.token })
  assert.equal(listed.status, 200)
  assert.deepEqual(listed.json.backups, [{ file: `${id}-20260101T000000Z.tar.zst`, bytes: 1234, sha256: 'c'.repeat(64), createdAt: 1_700_000_000_000 }])

  const missingFile = await h.api('POST', `${BASE}/instances/${id}/restore`, { token: ALICE.token, body: {} })
  assert.equal(missingFile.status, 400)
  assert.equal(missingFile.json.error.code, 'invalid-request')

  await h.api('POST', `${BASE}/instances/${id}/start`, { token: ALICE.token })
  const running = await h.api('POST', `${BASE}/instances/${id}/restore`, { token: ALICE.token, body: { file: `${id}-20260101T000000Z.tar.zst` } })
  assert.equal(running.status, 409)
  assert.equal(running.json.error.code, 'instance-not-stopped')

  await h.api('POST', `${BASE}/instances/${id}/stop`, { token: ALICE.token })
  const restored = await h.api('POST', `${BASE}/instances/${id}/restore`, { token: ALICE.token, body: { file: `${id}-20260101T000000Z.tar.zst` } })
  assert.equal(restored.status, 202)
  assert.equal(restored.json.job.kind, 'instance.restore')
  assert.equal(restored.json.job.input.file, `${id}-20260101T000000Z.tar.zst`)
  const restoredJob = await settle(h.jobs, restored.json.job.id)
  assert.equal(restoredJob.state, 'succeeded', JSON.stringify(restoredJob.error))
  assert.deepEqual(h.backupCalls.at(-1), ['restore', id, `${id}-20260101T000000Z.tar.zst`])
})

test('更新：只给管理员，版本必须已导入；运行中的实例停—换—起，健康检查不过就回滚', async t => {
  const h = await harness()
  t.after(() => h.close())
  const id = await ensureInstance(h, ALICE.token)

  const forbidden = await h.api('POST', `${BASE}/instances/${id}/update`, { token: ALICE.token, body: { version: '1.2.2' } })
  assert.equal(forbidden.status, 403)
  assert.equal(forbidden.json.error.code, 'forbidden')
  const unknown = await h.api('POST', `${BASE}/instances/${id}/update`, { token: ADMIN_TOKEN, body: { version: '9.9.9' } })
  assert.equal(unknown.status, 400)
  assert.equal(unknown.json.error.code, 'version-not-found')

  // 停着的实例：只换版本，不碰调度器；不给版本就用最新导入的那个。
  const defaultVersion = await h.api('POST', `${BASE}/instances/${id}/update`, { token: ADMIN_TOKEN })
  assert.equal(defaultVersion.status, 202)
  assert.equal(defaultVersion.json.job.kind, 'instance.update')
  assert.equal(defaultVersion.json.job.input.version, '1.2.3')
  const idle = await settle(h.jobs, defaultVersion.json.job.id)
  assert.equal(idle.state, 'succeeded', JSON.stringify(idle.error))
  assert.equal(h.registry.get(id).state, 'stopped')

  // 运行中的实例：先停、再换、再起，调度器说 running 才算成功。
  await h.api('POST', `${BASE}/instances/${id}/start`, { token: ALICE.token })
  h.schedulerCalls.length = 0
  h.versions.calls.length = 0
  const rolling = await h.api('POST', `${BASE}/instances/${id}/update`, { token: ADMIN_TOKEN, body: { version: '1.2.2' } })
  const rolled = await settle(h.jobs, rolling.json.job.id)
  assert.equal(rolled.state, 'succeeded', JSON.stringify(rolled.error))
  assert.deepEqual(rolled.result, { instanceId: id, version: '1.2.2', previous: '1.2.3' })
  assert.deepEqual(h.schedulerCalls, [['stop', id], ['start', id], ['status', id]])
  assert.deepEqual(h.versions.calls, [['activate', id, '1.2.2']])
  assert.equal(h.registry.get(id).state, 'running')
  assert.equal(h.registry.get(id).version, '1.2.2')
  assert.ok(h.auditLines.some(line => line.event === 'control.instance-updated' && line.version === '1.2.2'))

  // 健康检查不过：停掉、回滚、重新拉起旧版本，作业以 update-health-check-failed 失败。
  h.scheduler.statusState = 'stopped'
  h.schedulerCalls.length = 0
  h.versions.calls.length = 0
  const broken = await h.api('POST', `${BASE}/instances/${id}/update`, { token: ADMIN_TOKEN, body: { version: '1.2.3' } })
  const failed = await settle(h.jobs, broken.json.job.id)
  assert.equal(failed.state, 'failed')
  assert.equal(failed.error.code, 'update-health-check-failed')
  assert.deepEqual(h.versions.calls, [['activate', id, '1.2.3'], ['rollback', id, '1.2.2']])
  assert.deepEqual(h.schedulerCalls.filter(call => call[0] !== 'status'), [['stop', id], ['start', id], ['stop', id], ['start', id]])
  const restored = h.registry.get(id)
  assert.equal(restored.state, 'running')
  assert.equal(restored.version, '1.2.2')
  assert.ok(h.auditLines.some(line => line.event === 'control.update-failed' && line.code === 'update-health-check-failed'))
})

test('作业列表：管理员看全部，普通用户只看自己实例的', async t => {
  const h = await harness()
  t.after(() => h.close())
  const aliceId = await ensureInstance(h, ALICE.token)
  const bobResponse = await h.api('POST', `${BASE}/instances`, { token: BOB.token })
  const bobJob = bobResponse.json.job

  const adminJobs = await h.api('GET', `${BASE}/jobs`, { token: ADMIN_TOKEN })
  assert.equal(adminJobs.status, 200)
  assert.equal(adminJobs.json.jobs.length, 2)
  const aliceJobs = await h.api('GET', `${BASE}/jobs`, { token: ALICE.token })
  assert.deepEqual(aliceJobs.json.jobs.map(job => job.instanceId), [aliceId])
  assert.deepEqual((await h.api('GET', `${BASE}/jobs?instanceId=${aliceId}`, { token: ALICE.token })).json.jobs.map(job => job.instanceId), [aliceId])

  const foreignList = await h.api(`GET`, `${BASE}/jobs?instanceId=${bobResponse.json.instance.id}`, { token: ALICE.token })
  assert.equal(foreignList.status, 404)
  assert.equal(foreignList.json.error.code, 'instance-not-found')
  const foreignJob = await h.api('GET', `${BASE}/jobs/${bobJob.id}`, { token: ALICE.token })
  assert.equal(foreignJob.status, 404)
  assert.equal(foreignJob.json.error.code, 'job-not-found')
  const ownJob = await h.api('GET', `${BASE}/jobs/${aliceJobs.json.jobs[0].id}`, { token: ALICE.token })
  assert.equal(ownJob.status, 200)
  assert.equal(ownJob.json.job.id, aliceJobs.json.jobs[0].id)
  assert.equal((await h.api('GET', `${BASE}/jobs/${bobJob.id}`, { token: ADMIN_TOKEN })).status, 200)
  assert.equal((await h.api('GET', `${BASE}/jobs/does-not-exist`, { token: ADMIN_TOKEN })).status, 404)

  // 两个创建作业都跑完之后再按状态筛：succeeded 两条，failed 一条都没有。
  await settle(h.jobs, bobJob.id)
  const filtered = await h.api('GET', `${BASE}/jobs?state=succeeded`, { token: ADMIN_TOKEN })
  assert.deepEqual(filtered.json.jobs.map(job => job.id).sort(), [aliceJobs.json.jobs[0].id, bobJob.id].sort())
  assert.deepEqual((await h.api('GET', `${BASE}/jobs?state=failed`, { token: ADMIN_TOKEN })).json.jobs, [])
  const badState = await h.api('GET', `${BASE}/jobs?state=weird`, { token: ADMIN_TOKEN })
  assert.equal(badState.status, 400)
})

test('空闲回收与版本列表只给管理员', async t => {
  const h = await harness()
  t.after(() => h.close())

  const forbidden = await h.api('POST', `${BASE}/reclaim`, { token: ALICE.token, body: { idleSeconds: 600 } })
  assert.equal(forbidden.status, 403)
  assert.equal(forbidden.json.error.code, 'forbidden')
  assert.equal((await h.api('GET', `${BASE}/versions`, { token: ALICE.token })).status, 403)

  const reclaimed = await h.api('POST', `${BASE}/reclaim`, { token: ADMIN_TOKEN, body: { idleSeconds: 600 } })
  assert.equal(reclaimed.status, 200)
  assert.deepEqual(reclaimed.json, { ok: true, checked: 2, stopped: ['u-000000000001'] })
  assert.deepEqual(h.idleCalls, [['reclaim', 600]])
  assert.deepEqual(h.auditLines.filter(line => line.event === 'control.reclaim'), [{ event: 'control.reclaim', subject: 'admin', checked: 2, stopped: ['u-000000000001'] }])

  const invalid = await h.api('POST', `${BASE}/reclaim`, { token: ADMIN_TOKEN, body: { idleSeconds: -1 } })
  assert.equal(invalid.status, 400)
  const listed = await h.api('GET', `${BASE}/versions`, { token: ADMIN_TOKEN })
  assert.equal(listed.status, 200)
  assert.deepEqual(listed.json.versions.map(entry => entry.version), ['1.2.2', '1.2.3'])
})

test('限流：每个主体一只桶（每分钟 120、突发 30），超了是 429 并带 Retry-After', async t => {
  let clock = 1_700_000_000_000
  const h = await harness({ now: () => clock })
  t.after(() => h.close())

  for (let count = 1; count <= 30; count += 1) {
    const response = await h.api('GET', `${BASE}/health`, { token: ALICE.token })
    assert.equal(response.status, 200, `第 ${count} 个请求`)
  }
  const limited = await h.api('GET', `${BASE}/health`, { token: ALICE.token })
  assert.equal(limited.status, 429)
  assert.equal(limited.json.error.code, 'rate-limited')
  assert.equal(limited.json.error.retryable, true)
  assert.ok(Number(limited.headers['retry-after']) >= 1)
  // 别的主体不受牵连；时间走过一秒，补进 2 个令牌，同一个主体又能发请求了。
  assert.equal((await h.api('GET', `${BASE}/health`, { token: BOB.token })).status, 200)
  clock += 1000
  assert.equal((await h.api('GET', `${BASE}/health`, { token: ALICE.token })).status, 200)
})

test('请求体：超过 256 KiB 是 413，坏 JSON 是 400；路径与方法不对是 404 与 405', async t => {
  const h = await harness()
  t.after(() => h.close())

  const oversized = await h.api('POST', `${BASE}/instances`, { token: ADMIN_TOKEN, raw: `{"quota":"${'x'.repeat(300 * 1024)}"}` })
  assert.equal(oversized.status, 413)
  assert.equal(oversized.json.error.code, 'payload-too-large')

  const malformed = await h.api('POST', `${BASE}/instances`, { token: ADMIN_TOKEN, raw: '{"quota":' })
  assert.equal(malformed.status, 400)
  assert.equal(malformed.json.error.code, 'invalid-json')

  const notObject = await h.api('POST', `${BASE}/instances`, { token: ADMIN_TOKEN, raw: '[1,2,3]' })
  assert.equal(notObject.status, 400)
  assert.equal(notObject.json.error.code, 'invalid-request')

  const justUnder = await h.api('POST', `${BASE}/instances`, { token: ADMIN_TOKEN, raw: `{"quota":{"maxRunSeconds":60},"pad":"${'x'.repeat(200 * 1024)}"}` })
  assert.equal(justUnder.status, 202)

  for (const path of ['/health', '/control/v2/health', `${BASE}/nope`, `${BASE}/instances/u-1/nope/extra`, `${BASE}/jobs/a/b`]) {
    const missing = await h.api('GET', path, { token: ADMIN_TOKEN })
    assert.equal(missing.status, 404, path)
    assert.equal(missing.json.error.code, 'not-found')
    assert.equal(missing.headers['x-control-api-version'], '1')
  }
  const wrongMethod = await h.api('PUT', `${BASE}/instances`, { token: ADMIN_TOKEN })
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.json.error.code, 'method-not-allowed')
  assert.equal(wrongMethod.headers.allow, 'GET, POST')
  assert.equal(wrongMethod.headers['x-control-api-version'], '1')
})

test('每一次状态变化都有审计行，审计里没有令牌', async t => {
  const h = await harness()
  t.after(() => h.close())

  const requested = await h.api('POST', `${BASE}/instances`, { token: ALICE.token })
  await settle(h.jobs, requested.json.job.id)
  const id = requested.json.instance.id
  await h.api('POST', `${BASE}/instances/${id}/start`, { token: ALICE.token })
  await h.api('POST', `${BASE}/instances/${id}/stop`, { token: ALICE.token })
  const backupJob = await h.api('POST', `${BASE}/instances/${id}/backups`, { token: ALICE.token })
  await settle(h.jobs, backupJob.json.job.id)
  const updateJob = await h.api('POST', `${BASE}/instances/${id}/update`, { token: ADMIN_TOKEN, body: { version: '1.2.2' } })
  await settle(h.jobs, updateJob.json.job.id)
  const destroyJob = await h.api('DELETE', `${BASE}/instances/${id}`, { token: ADMIN_TOKEN, body: { confirm: id } })
  await settle(h.jobs, destroyJob.json.job.id)
  await h.api('POST', `${BASE}/reclaim`, { token: ADMIN_TOKEN, body: { idleSeconds: 60 } })

  assert.deepEqual(h.auditLines.map(line => line.event), [
    'control.instance-requested',
    'control.instance-created',
    'control.instance-started',
    'control.instance-stopped',
    'control.backup-requested',
    'control.instance-backed-up',
    'control.update-requested',
    'control.instance-updated',
    'control.instance-destroy-requested',
    'control.instance-destroyed',
    'control.reclaim',
  ])
  const dump = JSON.stringify(h.auditLines)
  for (const token of [ADMIN_TOKEN, ALICE.token, BOB.token]) assert.ok(!dump.includes(token), '审计里出现了令牌')
  assert.ok(!dump.includes('Bearer'))
})

test('命令行：instances、instance、start、stop、destroy --yes、jobs 打到活着的控制面', async t => {
  const h = await harness()
  t.after(() => h.close())
  const id = await ensureInstance(h, ALICE.token)
  const env = { TOKENWORKS_CONTROL_ROOT: h.root }
  // 每次调用单独接一份输出：断言看的是这一条命令自己写了什么。
  const run = async (args, { token = ADMIN_TOKEN } = {}) => {
    const capture = captureOutput()
    capture.install()
    try {
      const code = await main([...args, '--root', h.root, ...(token === null ? [] : ['--token', token])], env)
      return { code, text: capture.text() }
    } finally {
      setOutput()
    }
  }

  const listed = await run(['instances', '--json'])
  assert.equal(listed.code, 0)
  const document = JSON.parse(listed.text)
  assert.equal(document.ok, true)
  assert.deepEqual(document.instances.map(instance => instance.id), [id])

  const detail = await run(['instance', id])
  assert.equal(detail.code, 0)
  assert.ok(detail.text.includes(`实例：${id}`))
  assert.ok(detail.text.includes('状态：stopped'))

  const started = await run(['start', id])
  assert.equal(started.code, 0)
  assert.equal(started.text, `已启动：${id}\n`)
  const stopped = await run(['stop', id])
  assert.equal(stopped.code, 0)
  assert.equal(stopped.text, `已停止：${id}\n`)

  const jobs = await run(['jobs', '--json'])
  assert.equal(jobs.code, 0)
  const jobDocument = JSON.parse(jobs.text)
  assert.equal(jobDocument.ok, true)
  assert.deepEqual(jobDocument.jobs.map(job => job.kind), ['instance.create'])

  const refused = await run(['destroy', id])
  assert.equal(refused.code, 14)
  assert.ok(refused.text.includes('--yes'))
  assert.equal(h.registry.get(id).state, 'stopped')

  const accepted = await run(['destroy', id, '--yes'])
  assert.equal(accepted.code, 0)
  assert.match(accepted.text, new RegExp(`^已提交删除：${id}（作业 .+）\n$`))
  const destroyed = h.jobs.list({ instanceId: id }).find(job => job.kind === 'instance.destroy')
  assert.equal((await settle(h.jobs, destroyed.id)).state, 'succeeded')
  assert.equal(getOrNull(h.registry, id), null)

  // 令牌不对：退出码 1，错误文档里是控制面的错误码。
  const rejected = await run(['instances'], { token: 'wrong-token' })
  assert.equal(rejected.code, 1)
  assert.ok(rejected.text.includes('tokenworks-control:'))

  // 没有令牌文件（测试里的控制面是直接给令牌起的）也没给 --token：退出码 2，并提示先起控制面。
  const missing = await run(['instances'], { token: null })
  assert.equal(missing.code, 2)
  assert.ok(missing.text.includes('tokenworks-control serve'))
})

test('TCP 监听不带 TLS 直接拒绝，套接字文件也不留下', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tw-control-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const control = resolveControl({ TOKENWORKS_CONTROL_ROOT: root })
  // 参数在动套接字之前就核一遍，模块不会被碰到。
  const modules = { control, registry: {}, scheduler: {}, jobs: {}, backup: {}, idle: {}, versions: {}, audit: { write: () => {} }, verifier: null, adminToken: ADMIN_TOKEN }

  await assert.rejects(
    createControlServer({ ...modules, listen: { host: '127.0.0.1', port: 0 } }),
    error => error.code === 'insecure-listener',
  )
  await assert.rejects(
    createControlServer({ ...modules, listen: { host: '127.0.0.1', port: 0 }, tls: { cert: join(root, 'missing.crt'), key: join(root, 'missing.key') } }),
    error => error.code === 'ENOENT',
  )
  assert.equal(existsSync(control.socketPath), false)
})

test('serve：建 control.json 与 admin.token，装上真正的模块起控制面，SIGTERM 后干净退出', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tw-control-serve-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bin = fileURLToPath(new URL('../../edition/runtime/control/bin/tokenworks-control.mjs', import.meta.url))
  const child = spawn(process.execPath, [bin, 'serve', '--root', root], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  t.after(() => { child.kill('SIGKILL') })

  for (let attempt = 0; attempt < 500 && !stdout.includes('控制面已启动') && child.exitCode === null; attempt += 1) await sleep(20)
  assert.ok(stdout.includes('控制面已启动'), `serve 没有起来：${stdout}${stderr}`)

  const control = resolveControl({ TOKENWORKS_CONTROL_ROOT: root })
  const token = readFileSync(control.adminTokenFile, 'utf8').trim()
  assert.match(token, /^[0-9a-f]{64}$/)
  assert.equal(statSync(control.adminTokenFile).mode & 0o777, 0o600)
  assert.equal(statSync(control.root).mode & 0o777, 0o700)
  assert.equal(statSync(control.socketPath).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(readFileSync(control.configFile, 'utf8')), {
    scheduler: { backend: 'process' },
    auth: { issuer: '', audience: '', jwksUrl: '' },
    idleSeconds: 3600,
  })
  // 没配 OIDC：控制面照常起，普通令牌一律 401。
  assert.ok(stdout.includes('未配置 OIDC'))

  const health = await new Promise((resolve, reject) => {
    const req = http.request({ socketPath: control.socketPath, method: 'GET', path: `${BASE}/health`, headers: { authorization: `Bearer ${token}` } }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }))
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(health.status, 200, stderr)
  assert.deepEqual(health.json, { ok: true, apiVersion: 1, instances: 0, running: 0, queuedJobs: 0 })

  const exited = new Promise(resolve => { child.once('exit', (code, signal) => resolve({ code, signal })) })
  child.kill('SIGTERM')
  // 兜底的定时器用完就清掉：否则它会把测试进程多留 10 秒。
  let timer = null
  const result = await Promise.race([exited, new Promise(resolve => { timer = setTimeout(() => resolve('timeout'), 10_000) })])
  clearTimeout(timer)
  assert.deepEqual(result, { code: 0, signal: null }, stderr)
  assert.equal(existsSync(control.socketPath), false)
})
