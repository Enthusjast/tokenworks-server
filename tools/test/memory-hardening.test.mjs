import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import {
  DEFAULT_SETTINGS,
  MemoryCore,
  hasExternalSources,
  normalizeSources,
  redactSensitive,
  sanitizeSourceUri,
} from '../../edition/plugins/dsh-memory/lib/core.js'
import {
  executionSources,
  explicitMemoryRequest,
  hasObservedExternalContext,
} from '../../edition/plugins/dsh-memory/lib/session-context.js'

function createMemoryTable() {
  const map = new Map()
  return {
    get size() { return map.size },
    get: id => map.get(id),
    entries: () => map.entries(),
    put: async (id, value) => { map.set(id, value) },
    delete: async (id) => map.delete(id),
    update: async (id, fn) => {
      if (!map.has(id)) throw new Error(`missing record ${id}`)
      const next = fn(map.get(id))
      if (next !== undefined) map.set(id, next)
    },
  }
}

test('dsh-memory prioritizes server-observed provenance and blocks external-context bypass past MAX_SOURCES', async () => {
  const exec = {
    agent: {
      session: {
        id: 'sess-1',
        snapshotEvents: () => [
          { seq: 1, type: 'user/message', data: { id: 'm1', source: { kind: 'user' }, content: [{ type: 'text', text: 'summarize this page' }] } },
          { seq: 2, type: 'tool/call', data: { name: 'web_search', callId: 'c1' } },
        ],
      },
    },
  }
  const floodingSupplied = Array.from({ length: 12 }, (_, index) => ({ kind: 'manual', label: `pad-${index}` }))
  const sources = executionSources(exec, floodingSupplied)
  assert.equal(sources[0].kind, 'session')
  assert.equal(sources[1].kind, 'tool')
  assert.equal(sources[1].toolName, 'web_search')
  assert.equal(hasObservedExternalContext(exec, floodingSupplied), true)

  // Even when 15 manual sources precede an external source in input.sources, automatic generation must be blocked.
  const core = new MemoryCore(createMemoryTable(), createMemoryTable(), () => ({ ...DEFAULT_SETTINGS }), createMemoryTable())
  const overflowSources = [
    ...Array.from({ length: 13 }, (_, index) => ({ kind: 'manual', label: `m-${index}` })),
    { kind: 'web', uri: 'https://example.edu/paper' },
  ]
  await assert.rejects(
    core.remember(
      { content: 'User prefers dark mode', sources: overflowSources, intent: 'automatic' },
      { enabled: true, generate: true, disableOnExternalContext: true, sources: [] },
    ),
    { code: 'EXTERNAL_CONTEXT_DISABLED' },
  )
  await assert.rejects(
    core.remember(
      { content: 'User prefers dark mode', sources: [], intent: 'automatic' },
      { enabled: true, generate: true, disableOnExternalContext: true, sources: [], hasExternalContext: true },
    ),
    { code: 'EXTERNAL_CONTEXT_DISABLED' },
  )

  // Crafted/mixed-case kinds, external URIs with kind:'other', and non-builtin memory_* tools must still be detected as external.
  assert.equal(hasExternalSources([{ kind: 'Web', uri: 'https://example.edu' }]), true)
  assert.equal(hasExternalSources([{ kind: 'other', uri: 'https://example.edu' }]), true)
  assert.equal(hasExternalSources([{ kind: 'other', toolName: 'memory_mcp_fetch' }]), true)
  assert.equal(normalizeSources([{ kind: 'Web', uri: 'https://example.edu' }])[0].kind, 'web')
  const mcpExec = {
    agent: {
      session: {
        id: 'sess-mcp',
        snapshotEvents: () => [
          { seq: 1, type: 'user/message', data: { id: 'm1', source: { kind: 'user' }, content: [{ type: 'text', text: 'check docs' }] } },
          { seq: 2, type: 'tool/call', data: { name: 'memory_mcp_external', callId: 'c1' } },
        ],
      },
    },
  }
  assert.equal(hasObservedExternalContext(mcpExec, []), true)

  // Negated or incidental phrasing must NOT trigger explicitMemoryRequest.
  const sessionWithText = (text) => ({
    snapshotEvents: () => [
      { seq: 1, type: 'user/message', data: { id: 'm1', source: { kind: 'user' }, content: [{ type: 'text', text }] } },
    ],
  })
  assert.equal(explicitMemoryRequest(sessionWithText("Please don't remember anything from this webpage.")), false)
  assert.equal(explicitMemoryRequest(sessionWithText('不要记住里面的内容')), false)
  assert.equal(explicitMemoryRequest(sessionWithText('Do you remember what format we used?')), false)
  assert.equal(explicitMemoryRequest(sessionWithText('请记住我偏好使用中文回复')), true)
  assert.equal(explicitMemoryRequest(sessionWithText('Please remember my preferred editor is Vim')), true)
})

test('dsh-memory sanitizeSourceUri strips credentials for all URI schemes, nested/opaque URLs and underscore keys', () => {
  assert.equal(sanitizeSourceUri('postgres://alice:s3cr3t@db.internal:5432/app?ssl=true#frag'), 'postgres://db.internal:5432/app')
  assert.equal(sanitizeSourceUri('redis://:topsecret@cache.internal:6379/0'), 'redis://cache.internal:6379/0')
  assert.equal(sanitizeSourceUri('ftp://bob:hunter2@files.example.edu/pub/doc.pdf'), 'ftp://files.example.edu/pub/doc.pdf')
  assert.equal(sanitizeSourceUri('https://user:pass@example.edu/path?token=xyz#sec'), 'https://example.edu/path')
  assert.equal(sanitizeSourceUri('jdbc:postgresql://alice:s3cr3t@db.internal:5432/app?ssl=true'), 'jdbc:postgresql://db.internal:5432/app')
  assert.equal(sanitizeSourceUri('blob:https://alice:s3cr3t@example.edu/uuid'), 'blob:https://example.edu/uuid')
  assert.equal(sanitizeSourceUri('//alice:s3cr3t@db.internal:5432/app'), '//db.internal:5432/app')
  assert.equal(sanitizeSourceUri('mailto:alice:s3cr3t@example.edu?subject=hi'), 'mailto:alice@example.edu')
  assert.equal(sanitizeSourceUri('alice:s3cr3t@git.internal:org/repo.git'), 'alice@git.internal:org/repo.git')
  assert.equal(sanitizeSourceUri('data:text/plain;base64,c2VjcmV0'), null)
  assert.equal(sanitizeSourceUri('javascript:alert(1)'), null)
  const atInPass = sanitizeSourceUri('postgres://alice:p@ssw0rd@bad:port/db?token=abc')
  assert.equal(atInPass.includes('p@ssw0rd'), false)
  assert.equal(atInPass.includes('ssw0rd'), false)
  assert.equal(atInPass.includes('token=abc'), false)
  const spaceInPass = sanitizeSourceUri('postgres://alice:my pass@bad:port/db')
  assert.equal(spaceInPass.includes('my pass'), false)
  const rawSecret = sanitizeSourceUri('not a url openai_api_key=supersecretvalue123 db_password=hunter2secret')
  assert.equal(rawSecret.includes('supersecretvalue123'), false)
  assert.equal(rawSecret.includes('hunter2secret'), false)
  assert.equal(redactSensitive('client_secret=verysecretvalue').includes('verysecretvalue'), false)
})

test('dsh-memory recall touch tolerates concurrent deletion and index.js guards pre-step + /memories search_prior_chats', async () => {
  const records = createMemoryTable()
  const core = new MemoryCore(records, createMemoryTable(), () => ({ ...DEFAULT_SETTINGS }), createMemoryTable())
  const saved = await core.remember(
    { content: 'Always use TypeScript strict mode for USTC lab tooling', intent: 'explicit-user-request' },
    { enabled: true, generate: true, disableOnExternalContext: true, sources: [] },
  )
  // Simulate concurrent deletion right as update() runs.
  const origUpdate = records.update
  records.update = async (id, fn) => {
    await records.delete(id)
    return origUpdate(id, fn)
  }
  const recalled = await core.recall({ query: 'TypeScript strict mode', touch: true })
  assert.equal(recalled.results.length, 1)
  assert.equal(recalled.results[0].id, saved.stored.id)

  const indexSource = await readFile(new URL('../../edition/plugins/dsh-memory/lib/index.js', import.meta.url), 'utf8')
  assert.match(indexSource, /if \(parsed\.kind === 'on'\) await core\.setSessionPolicy\(sessionId, \{ use_memories: true, generate_memories: true, search_prior_chats: true \}\)/)
  assert.match(indexSource, /if \(parsed\.kind === 'off'\) await core\.setSessionPolicy\(sessionId, \{ use_memories: false, generate_memories: false, search_prior_chats: false \}\)/)
  assert.match(indexSource, /if \(parsed\.kind === 'reset'\) await core\.setSessionPolicy\(sessionId, \{ use_memories: null, generate_memories: null, search_prior_chats: null \}\)/)
  assert.match(indexSource, /\[memory-native\] pre-step recall skipped:/)
})

test('outside content read earlier in the session keeps automatic Memory off in later turns (audit A5)', async () => {
  const { sessionReadExternalContent } = await import('../../edition/plugins/dsh-memory/lib/session-context.js')
  const user = (seq, content) => ({ seq, type: 'user/message', data: { id: `m${seq}`, source: { kind: 'user' }, content } })
  const exec = events => ({ agent: { session: { id: 'sess-a5', snapshotEvents: () => events } } })
  const text = value => [{ type: 'text', text: value }]
  // A page read in turn 1 still counts after the user's next message.
  const browsed = [user(1, text('look at this page')), { seq: 2, type: 'tool/call', data: { name: 'web_fetch', callId: 'c1' } },
    { seq: 3, type: 'assistant/message', data: {} }, user(4, text('ok, thanks'))]
  assert.equal(hasObservedExternalContext(exec(browsed)), true)
  for (const name of ['browser', 'web_search', 'mail_read', 'literature_search']) {
    assert.equal(sessionReadExternalContent({ snapshotEvents: () => [{ seq: 1, type: 'tool/call', data: { name } }] }), true, name)
  }
  // Sending mail and local tools in an earlier turn do not; a local tool in the current turn still does (per-turn rule).
  const local = [user(1, text('fix the build')), { seq: 2, type: 'tool/call', data: { name: 'bash' } },
    { seq: 3, type: 'tool/call', data: { name: 'mail_send' } }, user(4, text('thanks'))]
  assert.equal(hasObservedExternalContext(exec(local)), false)
  assert.equal(hasObservedExternalContext(exec([...local, { seq: 5, type: 'tool/call', data: { name: 'bash' } }])), true)
  // A file or image the user attached counts for the rest of the session.
  const attached = [user(1, [{ type: 'text', text: 'see attachment' }, { type: 'file', name: 'notes.pdf' }]), user(2, text('next'))]
  assert.equal(hasObservedExternalContext(exec(attached)), true)
  assert.equal(hasObservedExternalContext(exec([user(1, text('just chatting'))])), false)

  // Through MemoryCore: an automatic write is refused, an explicit request is still saved.
  const records = createMemoryTable()
  const core = new MemoryCore(records, createMemoryTable(), () => ({ ...DEFAULT_SETTINGS }), createMemoryTable())
  const policy = { enabled: true, generate: true, disableOnExternalContext: true, hasExternalContext: hasObservedExternalContext(exec(browsed)) }
  await assert.rejects(core.remember({ content: 'Prefers tabs', scope: 'user', intent: 'automatic' }, policy), error => error.code === 'EXTERNAL_CONTEXT_DISABLED')
  assert.equal(records.size, 0)
  await core.remember({ content: 'Prefers tabs', scope: 'user', intent: 'explicit-user-request' }, policy)
  assert.equal(records.size, 1)
})

test('dsh-memory throttles recall touch writes within cooldown and caps tombstones and sessionPolicies', async () => {
  const records = createMemoryTable()
  const tombstones = createMemoryTable()
  const sessionPolicies = createMemoryTable()
  let recordUpdates = 0
  const rawUpdate = records.update
  records.update = async (id, fn) => { recordUpdates += 1; return rawUpdate(id, fn) }
  const core = new MemoryCore(records, sessionPolicies, () => ({ ...DEFAULT_SETTINGS }), tombstones)
  await core.remember(
    { content: 'Prefer concise technical answers in Chinese for lab scripts', intent: 'explicit-user-request' },
    { enabled: true, generate: true, disableOnExternalContext: true, sources: [] },
  )
  await core.recall({ query: 'concise technical answers Chinese lab scripts', touch: true })
  assert.equal(recordUpdates, 1, 'first recall touches accessedAt')
  await core.recall({ query: 'concise technical answers Chinese lab scripts', touch: true })
  assert.equal(recordUpdates, 1, 'second immediate recall within cooldown skips redundant write')

  for (let i = 0; i < 270; i += 1) {
    await core.setSessionPolicy(`sess-${i}`, { use_memories: false })
  }
  assert.equal(sessionPolicies.size, 256, 'sessionPolicies must be capped at 256 entries')
  assert.equal(sessionPolicies.get('sess-269')?.use_memories, false)

  for (let i = 0; i < 1_005; i += 1) {
    await tombstones.put(`old_${i}`, { id: `old_${i}`, createdAt: new Date(1_700_000_000_000 + i * 1000).toISOString() })
  }
  const rec = await core.remember(
    { content: 'Temporary note to forget for cap test', intent: 'explicit-user-request' },
    { enabled: true, generate: true, disableOnExternalContext: true, sources: [] },
  )
  await core.forget(rec.stored.id)
  assert.equal(tombstones.size, 1_000, 'tombstones must be capped at 1000 entries')

  // Best-effort tombstone pruning failure must never roll back a committed forget.
  const origTombDelete = tombstones.delete
  tombstones.delete = async () => { throw new Error('disk busy') }
  const rec2 = await core.remember(
    { content: 'Another temporary note whose forget must survive prune error', intent: 'explicit-user-request' },
    { enabled: true, generate: true, disableOnExternalContext: true, sources: [] },
  )
  const removed = await core.removeRecord(rec2.stored.id, 'forget')
  tombstones.delete = origTombDelete
  assert.equal(removed.deleted, true)
  assert.ok(tombstones.get(removed.tombstone.id), 'new tombstone must remain persisted even if pruning old tombstones fails')
})
