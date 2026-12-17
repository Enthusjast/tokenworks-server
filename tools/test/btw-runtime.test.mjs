// Extracted from school core 1d375d8834a91dca6d954d954cd0ba9850eaf5b5:scripts/test/published-ui-runtime.test.mjs; MIT historical / MulanPSL-2.0 current.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import { cp, mkdtemp, rm, writeFile as writeText } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyBuildPatchSet, patchSet } from '../build/vendored-patches.mjs'

const repo = fileURLToPath(new URL('../..', import.meta.url))
// 与 tools/build/build-campus.mjs 相同：把入库的 /btw 复制进临时 node_modules，应用 edition/plugins/dsh-btw/patches/。
async function patchedBtw(t, { tamper } = {}) {
  const modules = await mkdtemp(join(tmpdir(), 'btw-runtime-'))
  t.after(() => rm(modules, { recursive: true, force: true }))
  const root = join(modules, '@michengai/dsh-btw')
  await cp(new URL('../../edition/plugins/dsh-btw/', import.meta.url), root, { recursive: true })
  await tamper?.(root)
  const records = await applyBuildPatchSet(repo, patchSet('dsh-btw'), modules)
  return { modules, root, records, read: file => readFile(join(root, file), 'utf8') }
}

test('/btw side questions stay text only and hide the tool list', async t => {
  await assert.rejects(patchedBtw(t, { tamper: root => writeText(join(root, 'lib/index.js'), 'x') }), /01-btw-tools-locked-v1\.patch .* lib\/index\.js: input changed/)
  const { read } = await patchedBtw(t)
  const server = await read('lib/index.js')
  assert.equal(server.split('  const allowedTools = [];\n').length, 2)
  const client = await read('lib/client.js')
  assert.equal(client.split('false && /* @__PURE__ */ import_react10.default.createElement("label", { className: "btw-settings-field" }').length, 2)
  assert.match(client, /旁问只能用文字回答，不能调用工具/)
})

test('/btw side questions cannot post into the main session either (audit L18)', async t => {
  const { pathToFileURL } = await import('node:url')
  const server = await (await patchedBtw(t)).read('lib/index.js')
  assert.ok(!server.includes('isReplyToParent(name2, args, agent, parentNameOf) ||'))
  assert.equal(server.split('    const replyHint = "";\n').length, 2)
  assert.ok(!server.includes('every tool call is rejected except send_message'))
  assert.ok(server.includes('every tool call is rejected, including send_message'))
  const zh = JSON.parse(server.split('\n').find(line => line.startsWith('  "agent.promptPrefix": "\\u4F60')).trim().replace(/^"agent\.promptPrefix": /, '').replace(/,$/, ''))
  assert.match(zh, /包括 send_message：旁问的回答只留在旁问里/)
  assert.doesNotMatch(zh, /除 send_message 之外/)

  // The guard of a side question rejects a reply to its own parent like any other tool.
  const directory = await mkdtemp(join(tmpdir(), 'btw-guard-'))
  try {
    const stubSchema = 'const _c = () => new Proxy(function(){}, { get: () => _c, apply: () => _c() }); const z = new Proxy({}, { get: () => _c });'
    const harness = join(directory, 'btw-guard-harness.mjs')
    await writeText(harness, server
      .replace('import { SessionId } from "@deepseek-ai/dsh-session";', 'const SessionId = String;')
      .replace('import z from "@deepseek-ai/schemastery";', stubSchema)
      + '\nexport { createAnswerOnlyGuard as __guard };\n', 'utf8')
    const { __guard } = await import(pathToFileURL(harness).href)
    const guard = __guard(new Set(['side']), undefined, () => [])
    const agent = { id: 'side-1', session: { header: { parentSession: 'parent-1' } } }
    guard.own(agent)
    for (const args of [{ agent_id: 'parent-1', message: 'x' }, { agent: 'parent-1', message: 'x' }]) {
      assert.equal(typeof guard({ agent, name: 'send_message', arguments: args }), 'string')
    }
    assert.equal(typeof guard({ agent, name: 'read_file', arguments: {} }), 'string')
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('/btw official runtime patch preserves completed polling on normal finish, blocks closed/disposed revival, and registers commandUi disposer', async t => {
  const { execFileSync } = await import('node:child_process')
  const { pathToFileURL } = await import('node:url')
  const { modules, root, records } = await patchedBtw(t)
  {
    assert.deepEqual(records.map(r => `${r.id}:${r.file}`), [
      'btw-tools-locked-v1:lib/index.js',
      'btw-tools-locked-v1:lib/client.js',
      'btw-lifecycle-hygiene-v1:lib/index.js',
      'btw-lifecycle-hygiene-v1:lib/client.js',
    ])

    // Syntax check both patched runtime bundles.
    execFileSync(process.execPath, ['--check', join(root, 'lib/index.js')])
    execFileSync(process.execPath, ['--check', join(root, 'lib/client.js')])

    // Load patched SideJobs behaviorally without host peer packages.
    const serverSrc = await readFile(join(root, 'lib/index.js'), 'utf8')
    const stubSchema = 'const _c = () => new Proxy(function(){}, { get: () => _c, apply: () => _c() }); const z = new Proxy({}, { get: () => _c });'
    const harnessPath = join(modules, 'btw-sidejobs-harness.mjs')
    await writeText(
      harnessPath,
      serverSrc
        .replace('import { SessionId } from "@deepseek-ai/dsh-session";', 'const SessionId = String;')
        .replace('import z from "@deepseek-ai/schemastery";', stubSchema)
        + '\nexport { SideJobs as __SideJobs };\n',
      'utf8',
    )
    const { __SideJobs: SideJobs } = await import(pathToFileURL(harnessPath).href)

    // 1. Normal completion MUST remain queryable via completed cache (polling recovery).
    const normalJobs = new SideJobs(async () => ({
      result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'normal-answer' }] }),
      dispose: async () => {},
    }))
    const normalRes = await normalJobs.ask('sess-1', 'req-normal-1', 'hi')
    assert.equal(normalRes.kind, 'success')
    assert.equal(normalRes.text, 'normal-answer')
    assert.deepEqual(normalJobs.query('sess-1', 'req-normal-1'), { state: 'done', result: normalRes })

    // 2. Closing an in-flight job MUST NOT repopulate completed cache when the run finishes.
    let resolveInFlight
    const closedJobs = new SideJobs(async () => ({
      result: new Promise(resolve => { resolveInFlight = resolve }),
      dispose: async () => {
        resolveInFlight({ stopReason: 'completed', output: [{ type: 'text', text: 'late-answer' }] })
      },
    }))
    const inFlightPromise = closedJobs.ask('sess-1', 'req-close-1', 'hi')
    await new Promise(r => setImmediate(r))
    const closeRes = await closedJobs.close('sess-1', 'req-close-1')
    assert.equal(closeRes.kind, 'success')
    await inFlightPromise
    assert.deepEqual(closedJobs.query('sess-1', 'req-close-1'), { state: 'not-found' })
    assert.equal(closedJobs.completed.size, 0)

    // 3. Disposing SideJobs clears existing completed cache and prevents late completion writes.
    await normalJobs.dispose()
    assert.equal(normalJobs.completed.size, 0)
    assert.deepEqual(normalJobs.query('sess-1', 'req-normal-1'), { state: 'not-found' })

    // 4. Client commandUi hook registers its returned disposer via scope.effect,
    //    settingsScope disposes subscriptions/timers, native ask button cleans DOM, and BubbleStore caps global snapshots.
    const client = await readFile(join(root, 'lib/client.js'), 'utf8')
    assert.ok(client.includes('const off = attachOfficialBtw(scope.get("commandUi"), (sessionId) => claim(sessionId), t, isSubagent);\n      if (typeof off === "function") scope.effect(() => off);'))
    assert.ok(client.includes('scope.effect(() => () => settingsScope.dispose());'))
    assert.ok(client.includes('for (const btn of doc.querySelectorAll(".btw-native-ask-button")) btn.remove();'))
    assert.ok(client.includes('while (this.snapshot.length >= 60)'))
  }
})
