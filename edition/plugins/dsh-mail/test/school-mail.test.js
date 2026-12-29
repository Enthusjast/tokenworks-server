import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, DEFAULTS, SETTINGS_NAMESPACE, TOOL_NAMES } from '../src/host/index.js'
import { SEND_POLICY } from '../src/host/permission.js'
import { SCHOOL_SERVERS } from '../src/host/school-mail.js'

const school = { ...DEFAULTS, ...SCHOOL_SERVERS, readEnabled: true, sendEnabled: true, email: 'student@' + 'ustc.edu.cn' }
const agent = { id: 'live', session: { header: { origin: 'user' } } }
function host({ mode = 'workspace-write', confirm, connected = true, defaultsFail = false } = {}) {
  const value = { ...school }, calls = [], sections = [], tools = new Map(), gates = []
  let passwordReads = 0
  const ctx = {
    settings: { register: () => ({ get: () => value }), describe: () => [{ ns: SETTINGS_NAMESPACE, value }] },
    tools: { register: tool => tools.set(tool.name, tool), guard() {} },
    credentials: { resolve: async () => { passwordReads++; return undefined } },
    permissionPresets: { current: () => mode },
    systemPrompt: { section: item => sections.push(item) },
    oidcAccounts: connected && { async status(id) { assert.equal(id, 'ustc'); return { state: 'connected' } } },
    on(event, gate) { if (event === 'tools/pre-execute') gates.push(gate) },
    inject(deps, run) { if (deps.every(dep => this[dep])) run(this) },
    effect(_fn, label) { if (label && defaultsFail) throw new Error('defaults') },
    get: name => name === 'agents' ? { get: id => id === agent.id ? agent : undefined } : name === 'desktopServices' && confirm ? {
      canConfirm: () => true,
      confirmAction: async body => { calls.push(body); return confirm(body) },
    } : undefined,
  }
  apply(ctx)
  assert.equal(gates.length, 1)
  const check = (exec, result = 'allow') => gates[0](exec, async () => ({ kind: result }))
  const execute = exec => tools.get(exec.name).execute(exec.arguments, exec)
  return { value, sections, calls, tools, check, execute, reads: () => passwordReads }
}
const send = () => ({
  name: 'mail_send', agent, signal: new AbortController().signal,
  arguments: { to: ['a@example.edu'], subject: 'test', text: 'example body' },
})

test('one tool set, one security section and consistent approval wording even if defaults fail', async () => {
  const h = host({ defaultsFail: true })
  assert.equal(h.tools.size, 5)
  assert.equal(h.sections.length, 1)
  assert.ok(h.sections[0].text.includes(SEND_POLICY))
  assert.ok(h.tools.get('mail_send').description.includes(SEND_POLICY))
  assert.equal((await h.check(send())).kind, 'ask')
  h.value.sendEnabled = false
  assert.equal((await h.check(send())).kind, 'deny')
})

test('all mail tools fail closed on absent login or invalid school server, unrelated tools stay usable', async () => {
  for (const connected of [false, true]) {
    const h = host({ connected })
    if (connected) h.value.imapHost = 'example.edu'
    for (const name of Object.values(TOOL_NAMES)) assert.equal((await h.check({ ...send(), name })).kind, 'deny')
    assert.equal((await h.check({ name: 'shell' })).kind, 'allow')
    assert.equal(h.reads(), 0)
  }
})

test('native full access confirmation is one-shot, and refuses edited content or sender changes', async () => {
  const h = host({ mode: 'danger-full-access', confirm: () => true })
  const exec = send()
  assert.equal((await h.check(exec)).kind, 'allow')
  assert.deepEqual(h.calls[0], { kind: 'mail-send', from: school.email, fromName: '', to: ['a@example.edu'], cc: [], bcc: [],
    body: exec.arguments.text, subject: 'test', attachments: [], reply: false })
  exec.arguments.text = 'changed'
  await assert.rejects(h.execute(exec))
  assert.equal(h.reads(), 0)
  assert.equal((await h.check(exec)).kind, 'allow')
  h.value.email = 'someone@' + 'ustc.edu.cn'
  await assert.rejects(h.execute(exec))
  assert.equal(h.reads(), 0)
  assert.equal((await h.check(exec)).kind, 'allow')
  await assert.rejects(h.execute(exec), /password is not configured/)
  await assert.rejects(h.execute(exec))
  assert.equal(h.reads(), 1)
})

test('native confirmation rejects unavailable, oversized, delegated, cancelled, and unapproved sends', async () => {
  const mode = 'danger-full-access'
  assert.equal((await host({ mode }).check(send())).kind, 'deny')
  const h = host({ mode, confirm: () => false })
  for (const kind of ['cancel', 'deny', 'ask']) assert.equal((await h.check(send(), kind)).kind, kind)
  const foreign = { ...send(), agent: { ...agent } }
  assert.equal((await h.check(foreign)).kind, 'deny')
  agent.session.header.origin = 'subagent'
  try { assert.equal((await h.check(send())).kind, 'deny') } finally { agent.session.header.origin = 'user' }
  const long = send()
  long.arguments.text = '词'.repeat(3000)
  assert.equal((await h.check(long)).kind, 'deny')
  assert.equal(h.calls.length, 0)
  assert.equal((await h.check(send())).kind, 'cancel')
  assert.equal(h.calls.length, 1)
  assert.equal((await host({ mode, confirm: () => { throw new Error('bridge closed') } }).check(send())).kind, 'deny')
})
