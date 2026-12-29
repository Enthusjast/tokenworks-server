// 日志到条目的翻译（MOBILE-BRIDGE.md §5.2、§6.3）。事件的形状照 §14 在 rc.5 Host 里录下来的写。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { validateItem } from '../vendor/companion-protocol/index.js'
import { CompanionHost } from '../lib/companion-host.js'
import { DshAdapter } from '../lib/dsh/adapter.js'
import { ItemIndex } from '../lib/dsh/item-index.js'
import { codePoints, truncateBytes } from '../lib/util.js'
import { SessionTranslator, legacyApprovalId, unfinished, userParts, wireItem } from '../lib/dsh/translate.js'

const T = 1795773829000
const ev = (seq, type, data, extra = {}) => ({ seq, type, time: T + seq, data, ...extra })
const call = args => JSON.stringify(args)
const PHONE_REQUEST = '6691438e-ffe4-486b-9cf9-59bd42f8e105'

test('会话列表和搜索只生成本页摘要，按工作区、时间和搜索顺序返回可见项', async () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ sessionId: `s${i}`, updatedAt: i, cwd: '/other' }))
  for (const i of [7, 8]) rows[i].projections = { values: { userQuestions: { active: [{}, {}] } } }
  const hidden = [{ sessionId: 'blank', blank: true }, { sessionId: 'child', parentSessionId: 's1' }, { sessionId: 'agent', origin: 'subagent' }]
  const dsh = {
    list: async () => [...hidden, ...rows],
    search: async () => [...hidden, { sessionId: 'missing' }, ...rows],
    workspaces: () => [{ id: 'w', title: '项目', path: '/work', sessionIds: ['s2', 's7', 's8', 'agent'] }],
    modelCatalog: async () => undefined,
  }
  const visited = []
  const host = new CompanionHost({
    dsh, hub: { summaryListeners: new Set(), existingView(id) { visited.push(id) } },
    broker: { pendingApprovals: () => [], pendingQuestions: () => [{ sessionId: 's8' }] },
  })
  const request = async (method, params = {}) => (await host.execute(method, params, null, {})).result
  const synthetic = DshAdapter.cwdWorkspace('/other').id
  assert.deepEqual((await request('workspaces.list')).items.map(item => item.id), ['w', synthetic])
  const first = await request('sessions.list', { workspaceId: 'w', limit: 2 })
  assert.equal(first.nextCursor, '2')
  assert.deepEqual(first.items.map(item => item.id), ['s8', 's7'])
  assert.deepEqual(first.items.map(item => [item.state, item.pending.questions]), [['waiting', 1], ['waiting', 2]])
  const last = await request('sessions.list', { workspaceId: 'w', limit: 2, cursor: first.nextCursor })
  assert.equal(last.nextCursor, undefined)
  assert.deepEqual(last.items.map(item => item.id), ['s2'])
  const other = await request('sessions.list', { workspaceId: synthetic, limit: 1 })
  assert.equal(other.items[0].id, 's29')
  const hits = await request('sessions.search', { query: '项目' })
  const expected = rows.slice(0, 20).map(item => item.sessionId)
  assert.deepEqual(hits.items.map(item => item.id), expected)
  assert.deepEqual(visited, ['s8', 's7', 's2', 's29', ...expected])
})

test('摘要先折叠空白再按码点取前 200 字，正确处理临界空格和长回复', () => {
  const host = new CompanionHost({
    hub: { summaryListeners: new Set(), existingView: () => undefined },
    broker: { pendingApprovals: () => [], pendingQuestions: () => [] },
  })
  for (const response of [' \n短\t 句 ', ' '.repeat(500), '😀'.repeat(199) + '\r\n末', '字'.repeat(199) + '\t '.repeat(500),
    '\uFEFF' + '文 😀\n'.repeat(5000), 'x'.repeat(199) + '🚀后']) {
    const item = { sessionId: 's', projections: { values: { turnOutline: [{ response }] } } }
    const expected = [...response.replace(/\s+/g, ' ').trim()].slice(0, 200).join('')
    assert.equal(host.summaryOf(item, { owner: new Map() }).preview, expected || undefined)
  }
})

test('逆向读日志保留游标和事件顺序，乱序或重叠时仍保留较早页的首条记录', async () => {
  for (const overlap of [false, true]) {
    const calls = []
    const adapter = new DshAdapter({ sessionController: { async events({ throughSeq, beforeSeq }) {
      calls.push([throughSeq, beforeSeq])
      const seqs = beforeSeq === undefined ? [4, 7] : overlap ? [1, 4, 2, 2] : [1, 2]
      return {
        hasMore: beforeSeq === undefined,
        records: [{ type: 'metadata' }, ...seqs.map((seq, i) => ({ type: 'event', event: { seq, beforeSeq, i } }))],
      }
    } } })
    const events = await adapter.readLog('s', { throughSeq: 7 })
    assert.deepEqual(calls, [[7, undefined], [7, 4]])
    assert.deepEqual(events.map(event => event.seq), [1, 2, 4, 7])
    assert.equal(events[1].i, overlap ? 2 : 1)
    assert.equal(events[2].beforeSeq, overlap ? 4 : undefined)
  }
})

test('手机文本按完整码点截到 UTF-8 上限，保留原始 UTF-16 内容', () => {
  for (const value of ['', 'abc中😀x', '\uFEFFa\uD800x\uDC00', 'e\u0301🚀']) {
    assert.equal(codePoints(value), [...value].length)
    for (let bytes = 0; bytes <= Buffer.byteLength(value) + 1; bytes++) {
      let text = ''
      for (const point of value) {
        if (Buffer.byteLength(text + point) > bytes) break
        text += point
      }
      assert.deepEqual(truncateBytes(value, bytes), { text, truncated: text !== value })
    }
  }
  const prefix = '文'.repeat(2730)
  assert.deepEqual(truncateBytes(prefix + '😀'.repeat(100_000), 8192), { text: prefix, truncated: true })
})

export const EVENTS = [
  ev(0, 'permission/preset', { preset: 'workspace-write' }),
  ev(2, 'approval/policy', { policy: 'ask' }),
  ev(3, 'agent/inbox/spliced', { target: 'next-turn' }),
  ev(4, 'turn/start', { turn: 1 }),
  ev(7, 'system/message', { message: {} }, { surfaceOp: 'append' }),
  ev(8, 'user/message', { content: [{ type: 'text', text: '整理参考文献' }], source: { kind: 'user', rpcId: PHONE_REQUEST }, role: 'user' }, { surfaceOp: 'append' }),
  ev(9, 'user/message', { content: [{ type: 'text', text: '<system-reminder>…' }], source: { kind: 'skill-catalog' }, role: 'user' }, { surfaceOp: 'append' }),
  ev(12, 'request/header', {}),
  ev(14, 'session/title', { title: '整理参考文献' }),
  ev(15, 'assistant/message', { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'tool-call', id: 'call_1', name: 'bash', arguments: call({ description: 'List files', command: 'ls' }) }] } }, { surfaceOp: 'append' }),
  ev(16, 'tool/call', { turn: 1, step: 1, callId: 'call_1', name: 'bash', arguments: call({ description: 'List files', command: 'ls' }) }),
  ev(19, 'tool/result', { turn: 1, message: { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: 'a.txt\n' }], isError: false } }, { surfaceOp: 'append', sourceEventSeqs: [16] }),
  ev(23, 'tool/call', { turn: 1, step: 2, callId: 'call_2', name: 'bash', arguments: call({ description: 'Write outside', command: 'echo hi > /tmp/x', sandbox_permissions: 'danger-full-access' }) }),
  ev(24, 'approval/asked', { id: 'ap-1', toolName: 'bash', callId: 'call_2', reason: 'escalate' }),
  ev(25, 'approval/decided', { id: 'ap-1', outcome: 'rejected' }),
  ev(28, 'tool/result', { turn: 1, message: { role: 'tool', toolCallId: 'call_2', content: [{ type: 'text', text: 'denied' }], isError: true } }, { surfaceOp: 'append' }),
  ev(32, 'tool/call', { turn: 1, step: 3, callId: 'call_3', name: 'ask_user_question', arguments: call({ questions: [{ id: 'q1', question: '选哪个？', options: [{ label: 'A' }, { label: 'B' }] }] }) }),
  ev(33, 'tool/result', { turn: 1, message: { role: 'tool', toolCallId: 'call_3', content: [{ type: 'text', text: call({ answers: [{ id: 'q1', selected: ['A'] }] }) }], isError: false } }, { surfaceOp: 'append' }),
  ev(36, 'assistant/message', { turn: 1, step: 4, message: { role: 'assistant', content: [{ type: 'text', text: '已找到 12 篇。' }] } }, { surfaceOp: 'append' }),
  ev(37, 'future/thing', { x: 1 }, { surfaceOp: 'append' }),
  ev(38, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
  ev(39, 'turn/start', { turn: 2 }),
  ev(40, 'turn/end', { turn: 2, reason: { kind: 'cancelled' } }),
]

function translator() {
  const index = new ItemIndex(undefined)
  index.baseSeq = 1000
  index.recordRequest(PHONE_REQUEST, 'dev-A')
  index.recordAnswer(legacyApprovalId('s1', 'call_2'), { kind: 'device', deviceId: 'dev-B' })
  return new SessionTranslator({ sessionId: 's1', index })
}

const snapshot = t => t.ordered().map(item => ({ ...item }))

test('feeding the log in one go or in pieces gives the same items (reconnect consistency)', () => {
  const whole = translator()
  for (const event of EVENTS) whole.apply(event)
  for (let cut = 1; cut < EVENTS.length; cut += 3) {
    const split = translator()
    for (const event of EVENTS.slice(0, cut)) split.apply(event)
    for (const event of EVENTS) split.apply(event) // 重放的前半段被忽略
    assert.deepEqual(snapshot(split), snapshot(whole))
  }
})

test('items carry the right kinds, states and revisions, and every wire item validates', () => {
  const t = translator()
  for (const event of EVENTS) t.apply(event)
  const items = t.ordered()
  assert.deepEqual(items.map(item => item.kind), ['user-message', 'tool-call', 'tool-call', 'approval', 'question', 'assistant-message', 'unknown', 'notice'])
  const [user, list, write, approval, question, answer, unknown, notice] = items
  assert.equal(user.seq, 1000 + 16)
  assert.deepEqual(list, { ...list, status: 'ok', rev: 2, title: 'List files' })
  assert.equal(list.input.text, 'ls')
  assert.equal(write.status, 'denied')
  assert.equal(approval.state, 'rejected')
  assert.equal(question.state, 'answered')
  assert.equal(answer.text, '已找到 12 篇。')
  assert.equal(unknown.label, 'future/thing')
  assert.equal(notice.text, '已停止')
  assert.ok(items.every(item => !unfinished(item)))
  for (const recipient of ['dev-A', 'dev-B', 'dev-C']) for (const item of items) validateItem(wireItem(item, recipient))
})

test('from and by are rewritten per recipient (§7.3, §5.2)', () => {
  const t = translator()
  for (const event of EVENTS) t.apply(event)
  const user = t.ordered().find(item => item.kind === 'user-message')
  const approval = t.ordered().find(item => item.kind === 'approval')
  assert.equal(wireItem(user, 'dev-A').from, 'this-device')
  assert.equal(wireItem(user, 'dev-A').requestId, PHONE_REQUEST)
  assert.equal(wireItem(user, 'dev-B').from, 'other-device')
  assert.equal(wireItem(approval, 'dev-B').by, 'this-device')
  assert.equal(wireItem(approval, 'dev-A').by, 'other-device')
  const fresh = new SessionTranslator({ sessionId: 's1', index: Object.assign(new ItemIndex(undefined), { baseSeq: 1000 }) })
  for (const event of EVENTS) fresh.apply(event)
  assert.equal(wireItem(fresh.ordered()[0], 'dev-A').from, 'desktop')
})

test('a streamed reply keeps one id whether the commit event or the end frame arrives first (§14 item 4)', () => {
  for (const order of ['event-first', 'end-first']) {
    const directory = mkdtempSync(path.join(tmpdir(), 'tw-remote-index-'))
    const index = ItemIndex.forSession(directory, 's1')
    const live = new SessionTranslator({ sessionId: 's1', index })
    for (const event of EVENTS.slice(0, 9)) live.apply(event)
    const changes = []
    changes.push(...live.applyStream({ type: 'start', attemptId: 's1:1', startedAfterSeq: 13, turn: 1 }))
    changes.push(...live.applyStream({ type: 'chunk', attemptId: 's1:1', chunk: { type: 'text-delta', text: '已找到' } }))
    changes.push(...live.applyStream({ type: 'chunk', attemptId: 's1:1', chunk: { type: 'text-delta', text: ' 12 篇。' } }))
    const commit = ev(15, 'assistant/message', { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '已找到 12 篇。' }] } }, { surfaceOp: 'append' })
    const end = { type: 'end', attemptId: 's1:1', outcome: { kind: 'committed', eventType: 'assistant/message', seq: 15 } }
    if (order === 'event-first') { changes.push(...live.apply(commit)); changes.push(...live.applyStream(end)) } else { changes.push(...live.applyStream(end)); changes.push(...live.apply(commit)) }
    const added = changes.find(change => change.type === 'add')
    assert.equal(added.item.streaming, true)
    assert.deepEqual(changes.filter(change => change.type === 'delta').map(change => change.n), [0])
    const final = live.items.get(added.item.id)
    assert.equal(final.streaming, false)
    assert.equal(final.text, '已找到 12 篇。')
    // 重连后从日志重新翻译：同一个 id 和 seq。
    const again = new SessionTranslator({ sessionId: 's1', index: ItemIndex.forSession(directory, 's1') })
    for (const event of [...EVENTS.slice(0, 9), commit]) again.apply(event)
    const rebuilt = again.ordered().find(item => item.kind === 'assistant-message')
    assert.equal(rebuilt.id, added.item.id, order)
    assert.equal(rebuilt.seq, added.item.seq, order)
  }
})

test('an abandoned stream becomes a notice instead of a dangling reply', () => {
  const t = translator()
  t.applyStream({ type: 'start', attemptId: 'x', startedAfterSeq: 5 })
  t.applyStream({ type: 'chunk', attemptId: 'x', chunk: { type: 'text-delta', text: '一半' } })
  const changes = t.applyStream({ type: 'end', attemptId: 'x', outcome: { kind: 'abandoned' } })
  assert.equal(changes[0].item.kind, 'notice')
  validateItem(wireItem(changes[0].item, 'dev-A'))
})

test('a lost index restarts above the old numbers, so stale sinceSeq values fall back to a snapshot', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'tw-remote-index-'))
  const first = ItemIndex.forSession(directory, 's1')
  ItemIndex.remove(directory, 's1')
  const second = new ItemIndex(path.join(directory, 'x.jsonl'), { now: () => Date.now() + 5 })
  assert.ok(second.baseSeq > first.baseSeq)
  assert.ok(second.baseSeq < 2 ** 53)
})

test('an image in a user message carries its byte size from DSH (the attachment reference names it bytes)', () => {
  // 11-28 真机：手机发的 96×64 PNG 在 DSH 记录里是这样的形状。
  const content = [
    { type: 'text', text: 'Image check' },
    { type: 'image', attachment: { attachmentId: 'sha256:0b25', mediaType: 'image/png', width: 96, height: 64, bytes: 246, name: 'blue-check.png' } },
  ]
  const [, image] = userParts(content, 'session-1')
  assert.equal(image.size, 246)
  assert.equal(image.name, 'blue-check.png')
  assert.deepEqual([image.width, image.height, image.mediaType], [96, 64, 'image/png'])
  const legacy = userParts([{ type: 'image', mediaType: 'image/jpeg', width: 2, height: 2, byteLength: 10 }], 'session-1')
  assert.equal(legacy[0].size, 10, 'older references with byteLength still work')
  const unknown = userParts([{ type: 'image', mediaType: 'image/jpeg', width: 2, height: 2 }], 'session-1')
  assert.equal(unknown[0].size, 0)
})

test('developer and system messages stay on the computer: the phone gets no item for them (companion-v1 §4.3)', () => {
  // 11-28 真机：「Remote check 6b」里的 developer/message（注入的上下文）在手机上显示成一行 developer/message。
  const t = translator()
  t.apply(ev(1, 'developer/message', { message: { role: 'developer', content: [{ type: 'text', text: 'Skill: browser…' }] } }, { surfaceOp: 'append' }))
  t.apply(ev(2, 'system/message', { message: { role: 'system', content: 'You are…' } }, { surfaceOp: 'append' }))
  t.apply(ev(3, 'future/thing', { x: 1 }, { surfaceOp: 'append' }))
  assert.deepEqual(t.ordered().map(item => [item.kind, item.label]), [['unknown', 'future/thing']], 'only a genuinely unknown event shows up')
})
