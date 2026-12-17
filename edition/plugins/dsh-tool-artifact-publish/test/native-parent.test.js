// A PTC child's deliverable is held under its enclosing call and committed when that call succeeds.
// DSH 0.3 passes the enclosing call as { token, host } (upgrade guide tool-call-parent);
// the child must land under the outer call's token.
import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../lib/native.js'

function host() {
  const listeners = new Map(), appended = []
  const session = { header: { cwd: '/w' }, append: (type, data) => appended.push({ type, data }) }
  const fs = {
    resolve: async path => ({ path }), lstat: async () => ({ type: 'file' }), stat: async () => ({ type: 'file', size: 1 }),
    contains: () => true, processPath: target => `/w/${target.path}`,
  }
  const ctx = {
    effect() {}, on: (name, fn) => listeners.set(name, fn),
    agents: { turnBoundaryOf: () => ({ openTurnStartSeq: 0, lastTurn: 1 }) },
  }
  apply(ctx)
  const agent = { session, ctx: { get: () => fs } }
  const run = async (exec, result) => {
    await listeners.get('tools/post-execute')(exec, result, async () => ({ kind: 'allow' }))
    listeners.get('tools/result')(exec, result)
  }
  return { run, agent, appended }
}

test('nested deliverables commit with the outer call (parent { token, host })', async () => {
  const { run, agent, appended } = host()
  const outer = Symbol('outer'), signal = new AbortController().signal
  const child = { name: 'office_document', token: Symbol('child'), parent: { token: outer, host: undefined }, agent, signal, callId: 'child' }
  await run(child, { isError: false, value: { relativePath: 'report.docx' } })
  assert.equal(appended.length, 0, 'a child waits for its enclosing call')
  await run({ name: 'run_code', token: outer, agent, signal, callId: 'outer' }, { isError: false, value: {} })
  assert.deepEqual(appended, [{ type: 'deliverables/presented', data: { turn: 1, callId: 'outer', files: [{ path: '/w/report.docx' }] } }])
})
