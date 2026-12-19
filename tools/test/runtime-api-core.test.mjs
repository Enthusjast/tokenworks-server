// Runtime API 核心层：令牌、审计、限流、事件归一化、run 存储。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { resolve } from '../../edition/runtime/cli/lib/paths.mjs'
import {
  MAX_TTL_SECONDS, SCOPES, createToken, listTokens, parseScopes, revokeToken, verifyToken,
} from '../../edition/runtime/cli/lib/api/tokens.mjs'
import { createAudit } from '../../edition/runtime/cli/lib/api/audit.mjs'
import { createRateLimiter } from '../../edition/runtime/cli/lib/api/ratelimit.mjs'
import {
  MAX_EVENTS_BYTES, RUN_STATUSES, TERMINAL_STATUSES, appendEvent, createRun, findByIdempotencyKey,
  listRuns, markInterrupted, newRunId, readEvents, readRun, requestHash, updateRun,
} from '../../edition/runtime/cli/lib/api/runs.mjs'
import {
  modelOf, normalizeHostEvent, presentedPaths, textOf, usageOf,
} from '../../edition/runtime/cli/lib/api/normalize.mjs'

const temp = prefix => mkdtempSync(join(tmpdir(), prefix))

function layoutIn(root) {
  const prefix = join(root, 'prefix')
  mkdirSync(prefix, { recursive: true })
  return resolve({
    TOKENWORKS_PREFIX: prefix,
    XDG_DATA_HOME: join(root, 'data'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_CONFIG_HOME: join(root, 'config'),
  })
}

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex')
const modeOf = file => statSync(file).mode & 0o777
const codeOf = error => error?.code

// ───────────────────────────── 令牌 ─────────────────────────────

test('令牌：创建、校验、吊销、过期，磁盘上只有哈希没有口令', async () => {
  const root = temp('tokenworks-api-tokens-')
  try {
    const layout = layoutIn(root)
    const now = Date.UTC(2026, 0, 1)
    const { record, secret } = await createToken(layout, {
      name: 'ci', scopes: 'runs:read,runs:write', ttlSeconds: 3600, workspaceRoots: ['/srv/work'], now,
    })
    const shortLived = await createToken(layout, { name: 'short', scopes: 'runs:read', ttlSeconds: 60, now })
    assert.match(record.id, /^tok_[0-9a-f]{16}$/)
    assert.match(secret, /^twrt_tok_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/)
    assert.deepEqual(record.scopes, ['runs:read', 'runs:write'])
    assert.deepEqual(record.workspaceRoots, ['/srv/work'])
    assert.equal(record.expiresAt, new Date(now + 3_600_000).toISOString())
    assert.equal(shortLived.record.expiresAt, new Date(now + 60_000).toISOString())

    const stored = readFileSync(layout.apiTokensFile, 'utf8')
    assert.equal(stored.includes(secret), false, '口令不能落盘')
    assert.equal(stored.includes(sha256(secret)), true, '只留 sha256')
    assert.equal(stored.includes(shortLived.secret), false)
    assert.equal(modeOf(layout.apiTokensFile), 0o600)

    const listed = await listTokens(layout)
    assert.equal(listed.length, 2)
    assert.equal('hash' in listed[0], false, '列表不带哈希')
    assert.equal(listed.some(item => item.id === record.id), true)
    assert.deepEqual(listed.find(item => item.id === record.id), record)

    const first = await verifyToken(layout, secret, now)
    assert.equal(first.record.id, record.id)
    assert.equal(first.record.lastUsedAt, new Date(now).toISOString())
    // 60 秒内不重复写盘
    const second = await verifyToken(layout, secret, now + 30_000)
    assert.equal(second.record.lastUsedAt, new Date(now).toISOString())
    const third = await verifyToken(layout, secret, now + 61_000)
    assert.equal(third.record.lastUsedAt, new Date(now + 61_000).toISOString())

    // 过期
    assert.deepEqual(await verifyToken(layout, shortLived.secret, now + 60_001), { record: null, reason: 'expired' })
    assert.equal((await verifyToken(layout, shortLived.secret, now + 59_999)).record.id, shortLived.record.id)
    // 口令形状不对 / 未知 / 非字符串
    assert.deepEqual(await verifyToken(layout, 'nope', now), { record: null, reason: 'unknown' })
    assert.deepEqual(await verifyToken(layout, `twrt_tok_${'0'.repeat(16)}_${'a'.repeat(43)}`, now), { record: null, reason: 'unknown' })
    assert.deepEqual(await verifyToken(layout, undefined, now), { record: null, reason: 'unknown' })

    // 吊销后立刻失效（即使还没过期）
    const revoked = await revokeToken(layout, record.id, now + 1000)
    assert.equal(revoked.revokedAt, new Date(now + 1000).toISOString())
    assert.deepEqual(await verifyToken(layout, secret, now + 2000), { record: null, reason: 'revoked' })
    // 重复吊销保留第一次的时间
    assert.equal((await revokeToken(layout, record.id, now + 5000)).revokedAt, new Date(now + 1000).toISOString())
    await assert.rejects(revokeToken(layout, 'tok_ffffffffffffffff', now), error => codeOf(error) === 'no-such-token')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('令牌：作用域、有效期、工作区根、名字都要校验', async () => {
  const root = temp('tokenworks-api-tokens-scope-')
  try {
    const layout = layoutIn(root)
    assert.deepEqual(parseScopes('runs:read, runs:write'), ['runs:read', 'runs:write'])
    assert.deepEqual(parseScopes(['events:read']), ['events:read'])
    for (const bad of ['', 'runs:read,', 'runs:read,runs:read', 'runs:admin', ' runs:read ,runs:read', null, 42, []]) {
      assert.throws(() => parseScopes(bad), error => codeOf(error) === 'invalid-scope', `应拒绝：${JSON.stringify(bad)}`)
    }
    await assert.rejects(createToken(layout, { name: '', scopes: 'runs:read' }), error => codeOf(error) === 'invalid-token-name')
    await assert.rejects(createToken(layout, { name: 'x', scopes: 'runs:admin' }), error => codeOf(error) === 'invalid-scope')
    for (const ttl of [0, -1, 1.5, MAX_TTL_SECONDS + 1, '60']) {
      await assert.rejects(createToken(layout, { name: 'x', scopes: 'runs:read', ttlSeconds: ttl }), error => codeOf(error) === 'invalid-ttl')
    }
    await assert.rejects(createToken(layout, { name: 'x', scopes: 'runs:read', workspaceRoots: ['relative/path'] }), error => codeOf(error) === 'invalid-workspace-root')
    // 边界值合法
    const edge = await createToken(layout, { name: 'x', scopes: 'runs:read', ttlSeconds: MAX_TTL_SECONDS })
    assert.equal(edge.record.expiresAt !== null, true)
    const forever = await createToken(layout, { name: 'y', scopes: SCOPES.slice(0, 1) })
    assert.equal(forever.record.expiresAt, null)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('令牌：被改过的存储条目与损坏的存储文件都不能放行', async () => {
  const root = temp('tokenworks-api-tokens-tamper-')
  try {
    const layout = layoutIn(root)
    const { record, secret } = await createToken(layout, { name: 'ci', scopes: 'runs:read' })
    const store = JSON.parse(readFileSync(layout.apiTokensFile, 'utf8'))
    const original = store.tokens[0].hash
    // 换掉哈希（形状仍然合法）：口令对不上就是 unknown，而不是拿记录去比对。
    store.tokens[0].hash = original.startsWith('0') ? `1${original.slice(1)}` : `0${original.slice(1)}`
    writeFileSync(layout.apiTokensFile, JSON.stringify(store))
    assert.deepEqual(await verifyToken(layout, secret), { record: null, reason: 'unknown' })

    // 改掉 id：条目再也匹配不上。
    const renamed = JSON.parse(readFileSync(layout.apiTokensFile, 'utf8'))
    renamed.tokens[0].id = `tok_${'a'.repeat(16)}`
    writeFileSync(layout.apiTokensFile, JSON.stringify(renamed))
    assert.deepEqual(await verifyToken(layout, secret), { record: null, reason: 'unknown' })
    assert.equal(record.id !== renamed.tokens[0].id, true)

    // 结构坏了：整份存储不可信，一律报错而不是当空表用。
    writeFileSync(layout.apiTokensFile, '{"schemaVersion":1,"tokens":[{"id":"tok_' + '0'.repeat(16) + '"}]}')
    await assert.rejects(verifyToken(layout, secret), error => codeOf(error) === 'token-store-corrupt')
    await assert.rejects(listTokens(layout), error => codeOf(error) === 'token-store-corrupt')
    writeFileSync(layout.apiTokensFile, 'not json')
    await assert.rejects(listTokens(layout), error => codeOf(error) === 'token-store-corrupt')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('令牌：并发创建不丢条目', async () => {
  const root = temp('tokenworks-api-tokens-race-')
  try {
    const layout = layoutIn(root)
    const created = await Promise.all(Array.from({ length: 12 }, (_, index) => createToken(layout, { name: `t${index}`, scopes: 'runs:read' })))
    const listed = await listTokens(layout)
    assert.equal(listed.length, 12)
    assert.deepEqual(new Set(listed.map(item => item.id)).size, 12)
    for (const { record, secret } of created) {
      assert.equal((await verifyToken(layout, secret)).record.id, record.id)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// ───────────────────────────── 审计 ─────────────────────────────

test('审计：凭据一律涂改，权限 0600，写不进去也不抛错', async () => {
  const root = temp('tokenworks-api-audit-')
  try {
    const layout = layoutIn(root)
    const audit = createAudit(layout, { now: () => Date.UTC(2026, 0, 1) })
    assert.equal(audit.path, layout.apiAuditFile)
    await audit.write('run.created', {
      url: 'https://host/connect?token=abc',
      payload: '{"passphrase":"x"}',
      passphrase: 'x',
      headers: { authorization: 'Bearer sekret' },
      note: 'cookie: a=b',
      count: 3,
      big: 'y'.repeat(10_000),
    })
    const line = readFileSync(layout.apiAuditFile, 'utf8').trim()
    const parsed = JSON.parse(line)
    assert.equal(parsed.event, 'run.created')
    assert.equal(parsed.at, new Date(Date.UTC(2026, 0, 1)).toISOString())
    assert.equal(parsed.url, 'https://host/connect?token=***')
    assert.equal(parsed.payload, '{"passphrase":"***"}')
    assert.equal(parsed.passphrase, '***')
    assert.equal(parsed.headers.authorization, '***')
    assert.equal(line.includes('abc'), false)
    assert.equal(line.includes('sekret'), false)
    assert.equal(parsed.count, 3)
    assert.equal(Buffer.byteLength(parsed.big, 'utf8') <= 4096, true, '字符串封顶 4 KiB')
    assert.equal(modeOf(layout.apiAuditFile), 0o600)
    assert.equal(modeOf(dirname(layout.apiAuditFile)), 0o700)

    // 嵌套超过 4 层、循环引用都不能把写入打挂
    const circular = { name: 'root' }
    circular.self = circular
    await audit.write('deep', { a: { b: { c: { d: { e: { f: 1 } } } } }, circular })
    const deep = JSON.parse(readFileSync(layout.apiAuditFile, 'utf8').trim().split('\n')[1])
    assert.equal(deep.circular.self, '[circular]')
    assert.equal(typeof deep.a.b.c.d.e, 'string')

    // 目录建不出来（父路径是个普通文件）：write 照样 resolve
    const blocker = join(root, 'blocker')
    writeFileSync(blocker, 'x')
    const broken = createAudit({ apiAuditFile: join(blocker, 'audit.jsonl') })
    await broken.write('run.created', { a: 1 })
    await broken.write('run.created', { a: 2 })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('审计：超过上限就轮转，只保留 keep 份', async () => {
  const root = temp('tokenworks-api-audit-rotate-')
  try {
    const layout = layoutIn(root)
    const audit = createAudit(layout, { maxBytes: 400, keep: 2, now: () => 0 })
    for (let index = 0; index < 10; index += 1) await audit.write('run.step', { index, pad: 'p'.repeat(60) })

    assert.equal(existsSync(`${layout.apiAuditFile}.1`), true)
    assert.equal(existsSync(`${layout.apiAuditFile}.2`), true)
    assert.equal(existsSync(`${layout.apiAuditFile}.3`), false)
    const current = readFileSync(layout.apiAuditFile, 'utf8')
    assert.equal(Buffer.byteLength(current) <= 400, true)
    const lines = current.trim().split('\n').map(line => JSON.parse(line))
    assert.equal(lines.at(-1).index, 9, '最新的一条还在当前文件里')
    const rotated = readFileSync(`${layout.apiAuditFile}.1`, 'utf8').trim().split('\n')
    assert.equal(rotated.every(line => JSON.parse(line).event === 'run.step'), true)
    const kept = [current, readFileSync(`${layout.apiAuditFile}.1`, 'utf8'), readFileSync(`${layout.apiAuditFile}.2`, 'utf8')]
      .join('').trim().split('\n').length
    assert.equal(kept <= 10 && kept >= 3, true)

    // keep = 0：超限就直接清空
    const drop = createAudit({ apiAuditFile: join(root, 'drop.jsonl') }, { maxBytes: 100, keep: 0, now: () => 0 })
    await drop.write('a', { pad: 'p'.repeat(60) })
    await drop.write('b', { pad: 'p'.repeat(60) })
    assert.equal(readFileSync(join(root, 'drop.jsonl'), 'utf8').trim().split('\n').length, 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// ───────────────────────────── 限流 ─────────────────────────────

test('限流：打满 burst 之后拒绝，retryAfterMs 为正，按时间补充', () => {
  let clock = 1_000_000
  const limiter = createRateLimiter({ perMinute: 60, burst: 3, now: () => clock })
  assert.deepEqual(limiter.take('a'), { allowed: true, remaining: 2, retryAfterMs: 0 })
  assert.equal(limiter.take('a').allowed, true)
  assert.equal(limiter.take('a').remaining, 0)
  const refused = limiter.take('a')
  assert.equal(refused.allowed, false)
  assert.equal(refused.remaining, 0)
  assert.equal(refused.retryAfterMs > 0, true)
  assert.equal(refused.retryAfterMs, 1000, '60/分钟 = 每秒 1 个')

  // 别的 key 不受影响
  assert.equal(limiter.take('b').allowed, true)

  // 半秒补半个，够一个半但不够两个
  clock += 1500
  assert.equal(limiter.take('a').allowed, true)
  assert.equal(limiter.take('a').allowed, false)

  // 等够时间就恢复，桶不会超过 burst
  clock += 60_000
  assert.equal(limiter.take('a', 3).allowed, true)
  clock += 600_000
  assert.equal(limiter.take('a', 3).allowed, true)
  assert.equal(limiter.take('a', 3).allowed, false)

  // cost 大于 burst：永远拒绝，但 retryAfterMs 仍然是正数
  const impossible = limiter.take('a', 10)
  assert.equal(impossible.allowed, false)
  assert.equal(impossible.retryAfterMs > 0, true)

  // reset 之后立刻满桶
  limiter.reset('a')
  assert.equal(limiter.take('a', 3).allowed, true)
})

test('限流：key 超过 maxKeys 时淘汰最久没碰过的', () => {
  const limiter = createRateLimiter({ perMinute: 60, burst: 1, maxKeys: 2, now: () => 0 })
  limiter.take('old')
  limiter.take('new')
  limiter.take('fresh') // 淘汰 'old'
  assert.equal(limiter.take('new').allowed, false, '还在表里的 key 保持已扣减状态')
  assert.equal(limiter.take('old').allowed, true, '被淘汰的 key 重新满桶')
  assert.throws(() => createRateLimiter({ perMinute: 0, burst: 1 }), error => codeOf(error) === 'invalid-config')
  assert.throws(() => createRateLimiter({ perMinute: 1, burst: 0 }), error => codeOf(error) === 'invalid-config')
})

// ───────────────────────────── 事件归一化 ─────────────────────────────

test('归一化：五类 Host 事件各自映射成公开事件', () => {
  assert.deepEqual(normalizeHostEvent({ type: 'turn/start', seq: 3, time: 't', data: { turn: 1 } }), {
    type: 'turn.started', data: { turn: 1 },
  })

  assert.deepEqual(normalizeHostEvent({
    type: 'turn/end', seq: 4, time: 't', data: { turn: 1, reason: { kind: 'completed' } },
  }), { type: 'turn.ended', data: { turn: 1, outcome: 'completed' } })

  assert.deepEqual(normalizeHostEvent({
    type: 'turn/end', seq: 5, time: 't',
    data: { turn: 2, reason: { kind: 'blocked', reason: { kind: 'tool-denied' } } },
  }), { type: 'turn.ended', data: { turn: 2, outcome: 'blocked', cause: 'tool-denied' } })

  assert.deepEqual(normalizeHostEvent({
    type: 'turn/end', seq: 6, time: 't',
    data: { turn: 3, reason: { kind: 'error', error: { code: 'upstream', message: 'boom' } } },
  }), { type: 'turn.ended', data: { turn: 3, outcome: 'error', error: { code: 'upstream', message: 'boom' } } })

  // 没有 reason.kind：outcome 是 unknown，而不是崩掉
  assert.deepEqual(normalizeHostEvent({ type: 'turn/end', seq: 7, time: 't', data: { turn: 4 } }), {
    type: 'turn.ended', data: { turn: 4, outcome: 'unknown' },
  })

  const assistant = normalizeHostEvent({
    type: 'assistant/message', seq: 8, time: 't',
    data: {
      turn: 1, step: 2, interrupted: true,
      message: { role: 'assistant', content: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }] },
      usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14, cacheReadTokens: 2, reasoningTokens: 1 },
    },
  })
  assert.deepEqual(assistant, {
    type: 'message.assistant',
    data: {
      turn: 1, step: 2, text: 'a\nb', interrupted: true,
      usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14, cacheReadTokens: 2, reasoningTokens: 1 },
    },
  })

  assert.deepEqual(normalizeHostEvent({
    type: 'tool/call', seq: 9, time: 't', data: { turn: 1, step: 3, callId: 'c1', name: 'read', arguments: '{"path":"a"}' },
  }), {
    type: 'tool.called', data: { turn: 1, step: 3, callId: 'c1', name: 'read', arguments: '{"path":"a"}' },
  })

  assert.deepEqual(normalizeHostEvent({
    type: 'tool/result', seq: 10, time: 't',
    data: {
      turn: 1, step: 3,
      message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }], isError: true },
      error: { name: 'ToolError', code: 'denied', reason: 'sandbox' },
    },
  }), {
    type: 'tool.result',
    data: { turn: 1, step: 3, callId: 'c1', isError: true, text: 'ok', error: { name: 'ToolError', code: 'denied', reason: 'sandbox' } },
  })

  // isError 只认严格 true
  const notError = normalizeHostEvent({
    type: 'tool/result', seq: 11, time: 't', data: { message: { toolCallId: 'c2', content: 'plain', isError: 'yes' } },
  })
  assert.equal(notError.data.isError, false)
  assert.equal(notError.data.text, 'plain')
  assert.equal('error' in notError.data, false)
})

test('归一化：未知与畸形事件返回 null，绝不抛错', () => {
  for (const event of [
    null, undefined, 42, 'turn/start',
    { type: 'unknown/thing', data: {} },
    { type: 'session/created' },
    {},
  ]) {
    assert.equal(normalizeHostEvent(event), null, `应丢弃：${JSON.stringify(event ?? null)}`)
  }
  // 类型认得但 data 不是对象：照样给一条事件，字段补 null，不抛错。
  assert.deepEqual(normalizeHostEvent({ type: 'turn/start', data: null }), { type: 'turn.started', data: { turn: null } })
  // 映射得到的事件类型里缺字段：给 null 而不是抛错
  const bare = normalizeHostEvent({ type: 'tool/call' })
  assert.deepEqual(bare, { type: 'tool.called', data: { turn: null, step: null, callId: null, name: null, arguments: '' } })
  assert.equal(normalizeHostEvent({ type: 'tool/call', data: { arguments: { circular: true } } }).data.arguments, '{"circular":true}')
})

test('归一化：超长内容截断并带后缀，凭据被涂改', () => {
  const long = 'x'.repeat(300_000)
  const message = normalizeHostEvent({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: long }] } } })
  assert.equal(Buffer.byteLength(message.data.text, 'utf8') <= 256 * 1024, true)
  assert.equal(message.data.text.endsWith('\n…[truncated]'), true)
  assert.equal(message.data.text.startsWith('x'.repeat(100)), true)

  // 注意这里不能拿 `"token"` 当长字段：redact 会先把它涂掉，长度就不到上限了。
  const call = normalizeHostEvent({ type: 'tool/call', data: { arguments: `{"path":"${'y'.repeat(40_000)}"}` } })
  assert.equal(Buffer.byteLength(call.data.arguments, 'utf8') <= 16 * 1024, true)
  assert.equal(call.data.arguments.endsWith('\n…[truncated]'), true)

  const result = normalizeHostEvent({ type: 'tool/result', data: { message: { content: [{ type: 'text', text: long }] } } })
  assert.equal(Buffer.byteLength(result.data.text, 'utf8') <= 16 * 1024, true)

  // 涂改在截断之前：截断不会把凭据露出来
  const secret = normalizeHostEvent({
    type: 'tool/call', data: { arguments: `https://host/connect?token=abc${'z'.repeat(40_000)}` },
  })
  assert.equal(secret.data.arguments.includes('token=abc'), false)
  assert.equal(secret.data.arguments.includes('token=***'), true)

  // 多字节字符不会被切成两半
  const cjk = normalizeHostEvent({ type: 'tool/result', data: { message: { content: [{ type: 'text', text: '中'.repeat(20_000) }] } } })
  assert.equal(cjk.data.text.includes('\uFFFD'), false)
  assert.equal(Buffer.byteLength(cjk.data.text, 'utf8') <= 16 * 1024, true)
})

test('归一化：textOf / usageOf / modelOf / presentedPaths', () => {
  assert.equal(textOf({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), 'a\nb')
  assert.equal(textOf({ content: [] }), '')
  assert.equal(textOf(null), '')
  assert.equal(textOf({ content: 'raw' }), 'raw')

  assert.deepEqual(usageOf({ type: 'assistant/message', data: { usage: { inputTokens: 1, outputTokens: 2 } } }), { inputTokens: 1, outputTokens: 2 })
  assert.equal(usageOf({ type: 'assistant/message', data: {} }), null)
  assert.equal(usageOf({ type: 'assistant/message', data: { usage: { inputTokens: 1 } } }), null)
  assert.equal(usageOf({ type: 'tool/call', data: { usage: { inputTokens: 1, outputTokens: 2 } } }), null)

  assert.deepEqual(modelOf({ type: 'request/header', data: { header: { config: { provider: 'p', model: 'm', reasoningEffort: 'high' } } } }), {
    provider: 'p', model: 'm', reasoningEffort: 'high',
  })
  assert.deepEqual(modelOf({ type: 'request/context', data: { provider: 'p', model: 'm', contextWindow: 100 } }), { provider: 'p', model: 'm' })
  assert.equal(modelOf({ type: 'request/header', data: { header: {} } }), null)
  assert.equal(modelOf({ type: 'request/context', data: { provider: 'p' } }), null)
  assert.equal(modelOf({ type: 'turn/start', data: { provider: 'p', model: 'm' } }), null)

  assert.deepEqual(presentedPaths({ type: 'deliverables/presented', data: { files: [{ path: 'out/a.txt' }, { path: '/abs/b' }, { description: 'x' }] } }), ['out/a.txt', '/abs/b'])
  assert.deepEqual(presentedPaths({ type: 'deliverables/presented', data: {} }), [])
  assert.deepEqual(presentedPaths({ type: 'tool/call', data: { files: [{ path: 'a' }] } }), [])
})

// ───────────────────────────── run 存储 ─────────────────────────────

test('run：创建、读取、更新，id 不合法一律不碰文件系统', async () => {
  const root = temp('tokenworks-api-runs-')
  try {
    const layout = layoutIn(root)
    const id = newRunId()
    assert.match(id, /^run_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    const created = await createRun(layout, {
      id, status: 'queued', workspace: '/work/a', preset: 'default', permissionMode: 'ask',
      model: { provider: 'p', model: 'm' }, input: { text: 'hello' },
      idempotencyKey: 'k1', requestHash: requestHash({ workspace: '/work/a', preset: 'default', permissionMode: 'ask', model: { provider: 'p', model: 'm' }, input: { text: 'hello' } }),
      createdBy: { tokenId: 'tok_1', name: 'ci' },
    })
    assert.equal(created.schemaVersion, 1)
    assert.deepEqual(created.result, null)
    assert.deepEqual(created.artifacts, [])
    assert.equal(created.cancelRequested, false)
    assert.equal(modeOf(join(layout.apiRunsDir, `${id}.json`)), 0o600)

    assert.deepEqual(await readRun(layout, id), created)

    // 路径穿越、形状不对的 id：读返回 null，更新报 no-such-run，事件读写不落盘
    for (const bad of ['../../etc/passwd', 'run_../../x', 'run_1', '', 'run_' + 'f'.repeat(36), null, 42]) {
      assert.equal(await readRun(layout, bad), null, `应拒绝：${bad}`)
      await assert.rejects(updateRun(layout, bad, { status: 'running' }), error => codeOf(error) === 'no-such-run')
      assert.deepEqual(await readEvents(layout, bad), [])
      await assert.rejects(appendEvent(layout, bad, { type: 'x' }), error => codeOf(error) === 'invalid-run-id')
    }

    const updated = await updateRun(layout, id, { status: 'running', sessionId: 's1', startedAt: new Date().toISOString() })
    assert.equal(updated.status, 'running')
    assert.equal(updated.sessionId, 's1')
    assert.equal(updated.workspace, '/work/a')
    assert.equal((await readRun(layout, id)).status, 'running')

    await assert.rejects(updateRun(layout, newRunId(), { status: 'running' }), error => codeOf(error) === 'no-such-run')
    await assert.rejects(updateRun(layout, id, { status: 'flying' }), error => codeOf(error) === 'invalid-run-status')
    await assert.rejects(createRun(layout, { ...created }), error => codeOf(error) === 'run-conflict')
    await assert.rejects(createRun(layout, { id: '../evil' }), error => codeOf(error) === 'invalid-run-id')
    await assert.rejects(createRun(layout, { id: newRunId(), status: 'flying' }), error => codeOf(error) === 'invalid-run-status')

    assert.equal(await readRun(layout, newRunId()), null, '不存在的 run 是 null')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('run：终态不会被收尾的写改回去，除非显式给了 status', async () => {
  const root = temp('tokenworks-api-runs-terminal-')
  try {
    const layout = layoutIn(root)
    const id = newRunId()
    await createRun(layout, { id, workspace: '/work', input: { text: 'x' } })
    await updateRun(layout, id, { status: 'succeeded', result: { text: 'done', messages: [] } })
    const touched = await updateRun(layout, id, { artifacts: [{ id: 'a1', path: 'out.txt', name: 'out.txt', bytes: 3, source: 'presented' }] })
    assert.equal(touched.status, 'succeeded')
    assert.equal(touched.artifacts.length, 1)
    // patch 里带 status: undefined 也不行
    assert.equal((await updateRun(layout, id, { status: undefined })).status, 'succeeded')
    // 显式改状态是允许的（重跑、打断等）
    assert.equal((await updateRun(layout, id, { status: 'running' })).status, 'running')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('run：幂等键查到最近的一条，requestHash 对同一请求稳定', async () => {
  const root = temp('tokenworks-api-runs-idempotency-')
  try {
    const layout = layoutIn(root)
    const base = { workspace: '/work', preset: 'default', permissionMode: 'ask', model: { provider: 'p', model: 'm' }, input: { text: 'hi' } }
    assert.equal(requestHash(base), requestHash({ ...base, model: { model: 'm', provider: 'p' } }))
    assert.notEqual(requestHash(base), requestHash({ ...base, input: { text: 'other' } }))
    assert.equal(requestHash(base).length, 64)

    const first = newRunId()
    const second = newRunId()
    await createRun(layout, { id: first, workspace: '/work', input: { text: 'a' }, idempotencyKey: 'k', requestHash: requestHash(base), createdAt: '2026-01-01T00:00:00.000Z' })
    await createRun(layout, { id: second, workspace: '/work', input: { text: 'a' }, idempotencyKey: 'k', requestHash: requestHash(base), createdAt: '2026-01-02T00:00:00.000Z' })
    assert.equal((await findByIdempotencyKey(layout, 'k')).id, second)
    assert.equal(await findByIdempotencyKey(layout, 'nope'), null)
    assert.equal(await findByIdempotencyKey(layout, ''), null)
    assert.equal(await findByIdempotencyKey(layout, null), null)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('run：事件 seq 连续，进程重启后从事件文件接着排', async () => {
  const root = temp('tokenworks-api-runs-events-')
  try {
    const layout = layoutIn(root)
    const id = newRunId()
    await createRun(layout, { id, workspace: '/work', input: { text: 'x' } })
    const first = await appendEvent(layout, id, { type: 'turn.started', data: { turn: 1 } })
    const second = await appendEvent(layout, id, { type: 'turn.ended', data: { turn: 1 } })
    assert.equal(first.seq, 1)
    assert.equal(second.seq, 2)
    assert.equal(first.runId, id)
    assert.equal(typeof first.at, 'string')
    assert.equal(modeOf(join(layout.apiRunsDir, `${id}.events.jsonl`)), 0o600)

    // 并发追加也必须连续、不重号
    const burst = await Promise.all(Array.from({ length: 20 }, (_, index) => appendEvent(layout, id, { type: 'tool.called', data: { index } })))
    assert.deepEqual(burst.map(event => event.seq), Array.from({ length: 20 }, (_, index) => index + 3))

    // 换一份模块实例（模拟监督进程重启）：seq 从磁盘上接着排
    const fresh = await import(`../../edition/runtime/cli/lib/api/runs.mjs?fresh=${Date.now()}`)
    const afterRestart = await fresh.appendEvent(layout, id, { type: 'turn.started', data: { turn: 2 } })
    assert.equal(afterRestart.seq, 23)

    const all = await readEvents(layout, id)
    assert.deepEqual(all.map(event => event.seq), Array.from({ length: 23 }, (_, index) => index + 1))
    assert.deepEqual((await readEvents(layout, id, { since: 21 })).map(event => event.seq), [22, 23])
    assert.deepEqual((await readEvents(layout, id, { since: 0, limit: 2 })).map(event => event.seq), [1, 2])
    assert.deepEqual(await readEvents(layout, id, { since: 999 }), [])
    assert.deepEqual(await readEvents(layout, newRunId()), [])
    await assert.rejects(appendEvent(layout, id, { type: '' }), error => codeOf(error) === 'invalid-event')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('run：事件文件超过上限就拒绝追加，什么都不写', async () => {
  const root = temp('tokenworks-api-runs-cap-')
  try {
    const layout = layoutIn(root)
    const id = newRunId()
    await createRun(layout, { id, workspace: '/work', input: { text: 'x' } })
    const options = { maxEventsBytes: 600 }
    const written = await appendEvent(layout, id, { type: 'tool.called', data: { blob: 'x'.repeat(300) } }, options)
    assert.equal(written.seq, 1)
    const file = join(layout.apiRunsDir, `${id}.events.jsonl`)
    const sizeBefore = statSync(file).size
    assert.equal(sizeBefore <= 600, true)
    const refused = await appendEvent(layout, id, { type: 'tool.called', data: { blob: 'y'.repeat(300) } }, options)
    assert.equal(refused, null)
    assert.equal(statSync(file).size, sizeBefore, '拒绝时不能写半个字节')
    assert.deepEqual((await readEvents(layout, id)).map(event => event.seq), [1])
    assert.equal(MAX_EVENTS_BYTES, 32 * 1024 * 1024)
    // 默认上限下正常写入
    assert.equal((await appendEvent(layout, id, { type: 'tool.called', data: {} })).seq, 2)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('run：列表新的在前，分页与状态过滤稳定', async () => {
  const root = temp('tokenworks-api-runs-list-')
  try {
    const layout = layoutIn(root)
    const ids = []
    for (let index = 0; index < 5; index += 1) {
      const id = newRunId()
      ids.push(id)
      await createRun(layout, {
        id, workspace: '/work', input: { text: `run ${index}` },
        createdAt: new Date(Date.UTC(2026, 0, 1 + index)).toISOString(),
        status: index % 2 === 0 ? 'queued' : 'succeeded',
      })
    }
    const newestFirst = ids.slice().reverse()
    assert.deepEqual((await listRuns(layout)).map(run => run.id), newestFirst)
    assert.deepEqual((await listRuns(layout, { limit: 2 })).map(run => run.id), newestFirst.slice(0, 2))
    assert.deepEqual((await listRuns(layout, { limit: 2, after: newestFirst[1] })).map(run => run.id), newestFirst.slice(2, 4))
    assert.deepEqual((await listRuns(layout, { after: newestFirst[4] })), [])
    assert.deepEqual(await listRuns(layout, { after: newRunId() }), [], '游标找不到就到此为止')
    assert.deepEqual((await listRuns(layout, { status: 'queued' })).map(run => run.id), [ids[4], ids[2], ids[0]])
    assert.deepEqual((await listRuns(layout, { status: 'cancelled' })), [])
    assert.deepEqual((await listRuns(layout, { limit: 0 })).map(run => run.id), newestFirst)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('run：markInterrupted 把没结束的 run 记成 host-restarted', async () => {
  const root = temp('tokenworks-api-runs-restart-')
  try {
    const layout = layoutIn(root)
    const queued = newRunId()
    const running = newRunId()
    const done = newRunId()
    const failed = newRunId()
    for (const [id, status] of [[queued, 'queued'], [running, 'running'], [done, 'succeeded'], [failed, 'failed']]) {
      await createRun(layout, { id, workspace: '/work', input: { text: 'x' }, status })
    }
    assert.deepEqual([queued, running, done, failed].every(id => typeof id === 'string'), true)
    const stamp = Date.UTC(2026, 1, 1)
    assert.equal(await markInterrupted(layout, stamp), 2)

    for (const id of [queued, running]) {
      const run = await readRun(layout, id)
      assert.equal(run.status, 'failed')
      assert.deepEqual(run.error, { code: 'host-restarted', message: '监督进程重启，run 被打断' })
      assert.equal(run.finishedAt, new Date(stamp).toISOString())
    }
    assert.equal((await readRun(layout, done)).status, 'succeeded')
    assert.equal((await readRun(layout, failed)).error, null)
    // 再跑一次什么都不改
    assert.equal(await markInterrupted(layout, stamp + 1000), 0)
    assert.deepEqual(RUN_STATUSES.includes('waiting-approval'), true)
    assert.deepEqual(TERMINAL_STATUSES, ['succeeded', 'failed', 'cancelled'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})
