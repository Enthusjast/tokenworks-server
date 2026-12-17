import test from 'node:test'
import assert from 'node:assert/strict'
import { fork, spawn } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LadybugConnection } from '../lib/ladybug-client.js'
import { WorkspaceKnowledgeStore } from '../lib/store.js'

test('database worker preserves parameters and remains usable after a query error', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-worker-'))
  const connection = new LadybugConnection(join(root, 'index.lbug'))
  try {
    await assert.rejects(connection.rows('INVALID QUERY'), /Parser exception/)
    const text = "quote ' and 中文"
    assert.deepEqual(await connection.rows('RETURN $value AS value', { value: text }), [{ value: text }])
  } finally { await connection.close() }
})

test('a malformed first request gets an explicit failure and later queries still work', { timeout: 15000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-worker-poison-'))
  const worker = fileURLToPath(new URL('../lib/ladybug-worker.js', import.meta.url))
  // LadybugConnection never sends invalid requests, so exercise the raw protocol directly; stderr matches production.
  const child = fork(worker, [join(root, 'index.lbug')], { execArgv: [], serialization: 'json', windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('worker did not report ready')), 8000)
      child.once('message', message => { clearTimeout(timer); message?.ready === true ? resolve() : reject(new Error(`unexpected first message: ${JSON.stringify(message)}`)) })
      child.once('error', reject)
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`worker exited early with ${code}`)) })
    })
    child.send({ id: 1, operation: 'trim', statement: 'RETURN 1 AS value' })
    const failure = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('worker did not answer the malformed request')), 8000)
      child.once('message', message => { clearTimeout(timer); resolve(message) })
    })
    assert.deepEqual(failure, { id: 1, type: 'error', message: 'Invalid knowledge database request' })
    child.send({ id: 2, operation: 'query', statement: 'RETURN 1 AS value' })
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('worker stopped answering after a malformed request')), 8000)
      child.once('message', message => { clearTimeout(timer); resolve(message) })
    })
    assert.deepEqual(reply, { id: 2, type: 'result', rows: [{ value: 1 }] })
  } finally {
    child.disconnect()
    await new Promise(resolve => child.once('exit', resolve))
  }
})

test('an unmatchable request is logged and skipped instead of being sent back or hanging the queue', { timeout: 20000 }, async () => {
  // A request without an id cannot be matched by the parent; the worker must log it, skip it and never reply
  // (an unmatched reply would make the parent kill the worker). The node --test test process itself rides
  // the runner's IPC channel, where forking the worker behaves erratically, so run the raw protocol from
  // a plain node subprocess and transfer back only the verdict.
  const root = await mkdtemp(join(tmpdir(), 'studio-worker-unmatchable-'))
  const worker = fileURLToPath(new URL('../lib/ladybug-worker.js', import.meta.url))
  const harness = `
    import { fork } from 'node:child_process'
    const [worker, databasePath] = process.argv.slice(1)
    const child = fork(worker, [databasePath], { execArgv: [], serialization: 'json', windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => { stderr += chunk })
    const finish = verdict => {
      clearTimeout(deadline)
      console.log(JSON.stringify(verdict))
      child.disconnect()
      child.once('exit', () => process.exit(verdict.ok ? 0 : 1))
    }
    const deadline = setTimeout(() => finish({ ok: false, why: 'no answer within 10s', reply: null, stderr }), 10000)
    child.once('message', message => {
      if (message?.ready !== true) return finish({ ok: false, why: 'unexpected first message', reply: message, stderr })
      child.send({ operation: 'query', statement: 'RETURN 1 AS value' }) // no id: unmatchable
      child.send({ id: 1, operation: 'query', statement: 'RETURN 1 AS value' })
      child.once('message', reply => finish({
        ok: reply?.id === 1 && reply?.type === 'result'
          && stderr.includes('Ignored an invalid knowledge database request'),
        why: 'the follow-up query must be answered and stderr must carry the skip log',
        reply, stderr,
      }))
    })
  `
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', harness, worker, join(root, 'index.lbug')], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
    let stdout = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    const timer = setTimeout(() => reject(new Error('protocol harness did not finish in 15s')), 15000)
    child.once('exit', code => { clearTimeout(timer); resolve({ code, stdout }) })
    child.once('error', reject)
  })
  const verdict = JSON.parse(result.stdout)
  assert.ok(verdict.ok, `unmatchable-request scenario failed: ${JSON.stringify(verdict)}`)
})

test('missing standalone Node rejects work and closes without waiting forever', { timeout: 10000 }, async () => {
  const previous = process.env.DSH_OFFICE_NODE
  const root = await mkdtemp(join(tmpdir(), 'studio-missing-node-'))
  process.env.DSH_OFFICE_NODE = join(root, 'missing-node.exe')
  try {
    const connection = new LadybugConnection(join(root, 'index.lbug'))
    await assert.rejects(connection.rows('RETURN 1'), /ENOENT/)
    await assert.rejects(connection.close(), /ENOENT/)
  } finally {
    if (previous === undefined) delete process.env.DSH_OFFICE_NODE
    else process.env.DSH_OFFICE_NODE = previous
  }
})

test('a competing store reports the file lock and releases its worker', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-lock-'))
  const path = join(root, 'index.lbug')
  const first = new WorkspaceKnowledgeStore(path)
  await first.status()
  try {
    const second = new WorkspaceKnowledgeStore(path)
    await assert.rejects(second.status(), /lock/i)
    await assert.rejects(second.close(), /lock/i)
  } finally { await first.close() }
  const reopened = new WorkspaceKnowledgeStore(path)
  try { assert.equal((await reopened.status()).files, 0) }
  finally { await reopened.close() }
})
