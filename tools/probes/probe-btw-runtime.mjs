// Actual official command registry and tool executor; synthetic child activation and tools.
import assert from 'node:assert/strict'
import { loadNativeToolRoot, mountSessionLayer } from './probe-host-compat.mjs'
import { createRequire } from 'node:module'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'

if (!process.argv[2]) throw Error('Provide the campus package directory')
const campus = resolve(process.argv[2])
const require = createRequire(join(campus, 'node_modules/@michengai/dsh-btw/package.json'))
const load = name => import(pathToFileURL(require.resolve(name)))
const { Context } = await load('@deepseek-ai/cordis')
const { defineTool } = await load('@deepseek-ai/dsh-tools')
const { Session } = await load('@deepseek-ai/dsh-session')
const btw = await load('@michengai/dsh-btw')
const ctx = new Context(), owner = new Context()
const executed = []
// 0.3.0-rc.1 exports Session as a type only; the plugin reads just the header id and the event snapshot.
const events = []
// 0.3.0-rc.1 exports Session as a type only; the command registry appends command/run and
// command/done, and projections read them back through snapshotEvents.
const session = typeof Session?.create === 'function' ? Session.create('btw-parent') : {
  id: 'btw-parent',
  header: { id: 'btw-parent' },
  append(type, data) {
    const event = { type, data, seq: events.length + 1 }
    events.push(event)
    return event
  },
  snapshotEvents: () => events.slice(),
}
const parent = { id: 'btw-parent', ctx: owner, session, options: { maxTokens: 64000 } }
const signal = new AbortController().signal
try {
  // DSH 0.3: system-prompt needs sessionProjections, which needs a sessionData provider.
  await mountSessionLayer(ctx, load)
  for (const name of ['@deepseek-ai/dsh-system-prompt', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-commands']) await ctx.plugin((await load(name)).default)
  // 0.2.3-alpha.2 renamed the native executor to dsh-tool-registry-native.
  await ctx.plugin(await loadNativeToolRoot(load))
  for (const name of ['probe_write', 'probe_other', 'send_message']) ctx.tools.register(defineTool({ name,
    parameters: { agent_id: { type: 'string' } },
    output: { schema: { type: 'json' }, render: () => [{ type: 'text', text: 'Synthetic result' }] },
    execute(args) { executed.push({ name, ...args }); return { synthetic: true } },
  }))
  const execute = async (agent, name, args = {}) => (await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: name, name, arguments: JSON.stringify(args) }], agent, signal,
  })).results[0].result
  let disposed = false, registered
  ctx.provide('subagents', {
    // 0.3.0-rc.1 shape: the official fork is a continuable provider and the manager selects history itself.
    getProvider: name => name === 'fork' ? { inheritsParentContext: true, continuable: true } : registered?.name === name ? registered : undefined,
    // /btw registers its own fork provider; from 0.3.0-alpha.1 on the host only accepts it with `continuable: true`
    // (prepareContinuable is gone), and 1.4.6 adds the in-flight turn to the prompt as read-only reference instead.
    registerProvider(provider) {
      assert.equal(provider.continuable === true || typeof provider.start === 'function', true, 'rc.1 rejects a provider without continuable or start')
      registered = provider; return () => { registered = undefined }
    },
    // The official service from 0.2.2-rc.2 on: the plugin takes these two as the sign of the flat activation spec.
    rootOf: () => parent,
    namesOf: agent => agent === parent ? { self: 'lead' } : { self: 'side', parent: 'lead' },
    async startActivation({ childId, parent: receivingParent, agentOptions, prompt, delivery, ...rest }) {
      assert.equal(receivingParent, parent)
      assert.equal('request' in rest, false, 'Official activation fields belong directly on the spec')
      assert.equal(rest.provider, 'michengai-btw-fork')
      assert.equal(registered.continuable, true)
      assert.equal(registered.inheritsParentContext, true)
      // The parent is idle here, so no in-flight reference block is added.
      assert.doesNotMatch(prompt[0].text, /still-running turn/)
      assert.equal(delivery, 'caller')
      assert.equal(agentOptions.maxTokens, 32000)
      assert.match(prompt[0].text, /Synthetic side question/)
      const child = { id: childId, ctx: owner, session: { header: { id: childId, parentSession: parent.id } } }
      // Execute before any agent-created announcement: ownership must already deny side tools.
      // btw-tools-locked-v1 forces the allowlist empty and drops the reply allowance, so the
      // configured `allowedTools` below must have no effect: every side-question tool is denied.
      const blocked = await execute(child, 'probe_write')
      assert.equal(blocked.isError, true)
      assert.match(blocked.error.message, /BTW/)
      assert.equal((await execute(child, 'probe_other')).isError, true)
      assert.equal((await execute(child, 'send_message', { agent_id: 'unrelated-session' })).isError, true)
      // Audit 2026-11-24 L18: a side question cannot message its own main session either.
      assert.equal((await execute(child, 'send_message', { agent_id: parent.id })).isError, true)
      assert.equal(executed.length, 0)
      return { result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'Synthetic side answer' }] }),
        async dispose() { disposed = true },
      }
    },
  })
  const plugin = ctx.plugin(btw, { allowedTools: ['probe_write'], promptPrefix: 'Synthetic prompt' })
  await plugin
  assert.deepEqual(ctx.commands.list(parent).map(row => row.name), ['btw'])
  const command = ctx.commands.find(parent, 'btw')
  assert.equal(command.recordInput, false)
  const answer = await ctx.commands.execute(parent, '/btw Synthetic side question', [], signal)
  assert.deepEqual(answer.result, { kind: 'success', text: 'Synthetic side answer' })
  assert.equal(disposed, true)
  assert.equal((await execute(parent, 'probe_write')).isError, false)
  await plugin.dispose()
  assert.equal(ctx.commands.find(parent, 'btw'), undefined)
  assert.equal(registered, undefined)
  console.log('BTW official command/tool integration passed: the configured allowlist stays inert (every side tool denied, send_message included), parent tools unaffected, answer delivery and teardown; synthetic activation only.')
} finally {
  await owner.fiber.dispose()
  await ctx.fiber.dispose()
}
