import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import Registry from '@deepseek-ai/dsh-session-projection'
import { createMessage } from '@deepseek-ai/dsh-llm'
import { runtimeProjection } from '../lib/runtime-projection.js'

// DSH 0.3 builds sessions from sessionData; the 0.2.2-rc.5 SessionStore default export and
// checkpoint/restore are gone (upgrade guides session-construction-data, session-state-map).

test('real projection replay through sessionData excludes inherited model and tool time and survives re-registration', async t => {
  const { MemorySessionDataService, createUnpublishedSession } = await import('@deepseek-ai/dsh-agent-loop-testkit')
  const ctx = new Context()
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(Registry)
  const handle = await ctx.sessionProjections.register(runtimeProjection)
  t.after(() => ctx.fiber.dispose())
  const message = () => createMessage({ role: 'assistant', content: [], source: { kind: 'model', provider: 'synthetic', model: 'synthetic' } })
  const events = [
    { type: 'step/start', time: 1, data: { turn: 1, step: 1 } },
    { type: 'assistant/message', time: 100001, surfaceOp: 'append', data: { turn: 1, step: 1, stream: [], message: message() } },
    { type: 'step/end', time: 100002, data: { turn: 1, step: 1 } },
    { type: 'tool/call', time: 100003, data: { turn: 1, step: 2, callId: 'inherited', name: 'synthetic', arguments: '{}' } },
    { type: 'session/end-seed', time: 100004, data: { inherited: true } },
    { type: 'tool/result', time: 200003, surfaceOp: 'append', data: { turn: 1, step: 2, callId: 'inherited',
      message: createMessage({ role: 'tool', content: [], toolCallId: 'inherited', source: { kind: 'tool', callId: 'inherited' } }) } },
    { type: 'step/start', time: 200004, data: { turn: 2, step: 1 } },
    { type: 'assistant/message', time: 201004, surfaceOp: 'append', data: { turn: 2, step: 1, stream: [], message: message() } },
  ].map((event, seq) => ({ ...event, seq }))
  const source = await createUnpublishedSession(ctx, { id: 'runtime-parent', seed: events })
  const child = await createUnpublishedSession(ctx, { id: 'runtime-child', seed: events, inheritedEventCount: 4, meta: { isSeeded: true } })
  const runtime = session => ctx.sessionProjections.getProjections(session).values.tokenworksActivityRuntime
  assert.deepEqual(runtime(source), { llmMs: 101000, toolMs: 100000 })
  assert.deepEqual(runtime(child), { llmMs: 1000, toolMs: 0 })
  assert.equal(runtimeProjection.stateSchema.safeParse(JSON.parse(JSON.stringify(handle.stateOf(child)))).success, true)
  const before = runtime(child)
  await handle.dispose()
  await ctx.sessionProjections.register(runtimeProjection)
  assert.deepEqual(runtime(child), before)
})
