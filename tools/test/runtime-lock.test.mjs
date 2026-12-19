// 实例锁与操作锁、进程身份、进程树（§7.1、§7.2、§7.4）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireLock, lockFiles, readInstanceLock, withOperationLock } from '../../edition/runtime/cli/lib/lock.mjs'
import { identityFields, pidIdentity, sameIdentity, selfIdentity } from '../../edition/runtime/cli/lib/pid-identity.mjs'
import { resolve } from '../../edition/runtime/cli/lib/paths.mjs'
import { findPortListeners, isOurRuntime, listDescendants, terminateTree } from '../../edition/runtime/cli/lib/process-tree.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const temp = prefix => mkdtempSync(join(tmpdir(), prefix))

function layoutIn(root) {
  const prefix = join(root, 'prefix')
  mkdirSync(prefix, { recursive: true })
  return resolve({ TOKENWORKS_PREFIX: prefix, XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'state'), XDG_CONFIG_HOME: join(root, 'config') })
}

/** 起一个 Node 子进程；script 里可以用 process.send / console.log 跟父进程说话。 */
function childProcess(script, args = []) {
  const child = spawn(process.execPath, ['-e', script, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
  const output = []
  child.stdout.on('data', chunk => output.push(String(chunk)))
  child.stderr.on('data', chunk => output.push(String(chunk)))
  const exited = new Promise(resolve => child.on('exit', (code, signal) => resolve({ code, signal })))
  return { child, output, exited, text: () => output.join('') }
}

test('the lock is exclusive, names its holder and is handed over on release', async () => {
  const root = temp('tokenworks-lock-')
  try {
    const layout = layoutIn(root)
    const files = lockFiles(layout)
    assert.equal(files.instance, join(layout.prefix, 'locks', 'default.lock'))
    const first = await acquireLock(files.instance, { role: 'supervisor', instanceId: 'default', command: 'supervisor --port 3080' })
    assert.equal(first.acquired, true)
    const record = JSON.parse(readFileSync(files.instance, 'utf8'))
    assert.deepEqual([record.pid, record.role, record.instanceId, record.command], [process.pid, 'supervisor', 'default', 'supervisor --port 3080'])
    assert.equal((await readInstanceLock(layout)).pid, process.pid)

    const second = await acquireLock(files.instance, { role: 'supervisor', instanceId: 'default' })
    assert.equal(second.acquired, false)
    assert.equal(second.holder.pid, process.pid)

    await first.release()
    assert.equal(existsSync(files.instance), false)
    assert.equal(await readInstanceLock(layout), null)
    const third = await acquireLock(files.instance, { role: 'supervisor', instanceId: 'default' })
    assert.equal(third.acquired, true)
    third.releaseSync()
    assert.equal(existsSync(files.instance), false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('locks left by a dead process, by a reused PID or with unreadable content are cleaned', async () => {
  const root = temp('tokenworks-lock-stale-')
  try {
    const layout = layoutIn(root)
    const file = lockFiles(layout).operation
    mkdirSync(join(file, '..'), { recursive: true })
    const identity = selfIdentity()
    const record = overrides => `${JSON.stringify({ schemaVersion: 1, role: 'operation', instanceId: 'default', ...identityFields(identity), command: 'start', acquiredAt: new Date().toISOString(), ...overrides })}\n`
    const take = async () => {
      const lock = await acquireLock(file, { role: 'operation', instanceId: 'default', command: 'test' })
      assert.equal(lock.acquired, true)
      await lock.release()
    }

    writeFileSync(file, record({ pid: 2147483647 }))
    await take()
    // PID 被复用：进程还活着，但启动时刻不是写锁时的那个。
    writeFileSync(file, record({ pidStartTime: '999999999999' }))
    await take()
    // 机器重启过：boot_id 变了。
    writeFileSync(file, record({ bootId: '00000000-0000-0000-0000-000000000000' }))
    await take()
    // 命令行不是同一个。
    writeFileSync(file, record({ commandHash: 'deadbeef' }))
    await take()
    // 内容没写出来（持有者建了文件就崩了）。
    writeFileSync(file, '')
    await take()
    writeFileSync(file, '{"schemaVersion": 2, "pid": 1}')
    await take()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('release only removes the holder\'s own lock', async () => {
  const root = temp('tokenworks-lock-foreign-')
  try {
    const layout = layoutIn(root)
    const file = lockFiles(layout).instance
    const lock = await acquireLock(file, { role: 'supervisor', instanceId: 'default' })
    assert.equal(lock.acquired, true)
    // 锁文件被换成了别人的记录：释放时不能把它删掉。
    writeFileSync(file, `${JSON.stringify({ schemaVersion: 1, role: 'supervisor', instanceId: 'default', pid: 4242, pidStartTime: '1', bootId: null, commandHash: 'x', acquiredAt: 'later' })}\n`)
    await lock.release()
    assert.equal(existsSync(file), true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the operation lock serializes mutating commands, fails fast and lets children of the holder through', async () => {
  const root = temp('tokenworks-lock-operation-')
  const saved = process.env.TOKENWORKS_OPERATION_LOCK_HELD
  delete process.env.TOKENWORKS_OPERATION_LOCK_HELD
  try {
    const layout = layoutIn(root)
    const order = []
    const first = withOperationLock(layout, async () => { order.push('update:start'); await sleep(60); order.push('update:end'); return 1 }, { command: 'update --yes' })
    await sleep(10)
    await assert.rejects(withOperationLock(layout, async () => { order.push('start') }, { command: 'start' }), error => {
      assert.equal(error.code, 'locked')
      assert.match(error.message, /update --yes/)
      return true
    })
    assert.equal(await first, 1)
    assert.deepEqual(order, ['update:start', 'update:end'])
    // 锁已经释放：下一个命令拿得到。
    const next = await acquireLock(lockFiles(layout).operation, { role: 'operation', instanceId: 'default' })
    assert.equal(next.acquired, true)
    await next.release()
    // 持锁命令拉起的子命令（update 的 restart / status / doctor）不再抢锁。
    process.env.TOKENWORKS_OPERATION_LOCK_HELD = '1'
    const held = await acquireLock(lockFiles(layout).operation, { role: 'operation', instanceId: 'default' })
    assert.equal(held.acquired, true)
    try { assert.equal(await withOperationLock(layout, async () => 2, { command: 'restart' }), 2) } finally { await held.release() }
  } finally {
    if (saved === undefined) delete process.env.TOKENWORKS_OPERATION_LOCK_HELD
    else process.env.TOKENWORKS_OPERATION_LOCK_HELD = saved
    rmSync(root, { recursive: true, force: true })
  }
})

test('a process identity is its pid, start time, boot id and command line', () => {
  const identity = selfIdentity()
  assert.equal(identity.pid, process.pid)
  assert.equal(typeof identity.startTime, 'string')
  assert.equal(sameIdentity(identity, identityFields(identity)), true)
  const record = identityFields(identity)
  assert.equal(sameIdentity(identity, { ...record, pidStartTime: '1' }), false)
  assert.equal(sameIdentity(identity, { ...record, bootId: 'other' }), false)
  assert.equal(sameIdentity(identity, { ...record, commandHash: 'other' }), false)
  assert.equal(sameIdentity(null, record), false)
  assert.equal(sameIdentity(identity, null), false)
  assert.equal(pidIdentity(2147483647), null)
  assert.equal(pidIdentity(0), null)
  assert.equal(pidIdentity('12'), null)
})

test('descendants are found and a whole tree can be terminated', async () => {
  const tree = childProcess(`
    const { spawn } = require('node:child_process')
    const grand = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
    console.log('grand ' + grand.pid)
    setTimeout(() => {}, 60000)
  `)
  try {
    const grandPid = await new Promise((resolve, reject) => {
      const deadline = Date.now() + 10_000
      const poll = () => {
        const match = /grand (\d+)/.exec(tree.text())
        if (match) resolve(Number(match[1]))
        else if (Date.now() > deadline) reject(new Error(`no grandchild pid: ${tree.text()}`))
        else setTimeout(poll, 20)
      }
      poll()
    })
    await sleep(100)
    assert.deepEqual(listDescendants(tree.child.pid), [grandPid])
    const stubborn = await terminateTree({ root: tree.child.pid, group: tree.child.pid, graceMs: 2000 })
    assert.deepEqual(stubborn, [])
    await tree.exited
    assert.equal(pidIdentity(tree.child.pid), null)
    assert.equal(pidIdentity(grandPid), null)
  } finally { tree.child.kill('SIGKILL') }
})

test('a port listener is found even without the state file, and only our own Runtime counts', async () => {
  const root = temp('tokenworks-listener-')
  try {
    const layout = layoutIn(root)
    const marker = join(root, 'fake-dsh.js')
    writeFileSync(marker, '// fake\n')
    const listener = childProcess(`
      const { createServer } = require('node:net')
      const server = createServer()
      server.listen(0, '127.0.0.1', () => console.log('port ' + server.address().port))
    `, [marker])
    try {
      const port = await new Promise((resolve, reject) => {
        const deadline = Date.now() + 10_000
        const poll = () => {
          const match = /port (\d+)/.exec(listener.text())
          if (match) resolve(Number(match[1]))
          else if (Date.now() > deadline) reject(new Error(`no port: ${listener.text()}`))
          else setTimeout(poll, 20)
        }
        poll()
      })
      const found = findPortListeners(port)
      assert.deepEqual(found.map(identity => identity.pid), [listener.child.pid])
      assert.equal(isOurRuntime(found[0], layout), false, '别的进程不算本实例的 Runtime')
      const ours = { ...found[0], argv: [process.execPath, join(layout.prefix, 'versions', '0.3.3', 'runtime', 'dsh', 'bin.js')] }
      assert.equal(isOurRuntime(ours, layout), true)
      assert.equal(findPortListeners(1).some(identity => identity.pid === listener.child.pid), false)
    } finally { listener.child.kill('SIGKILL') }
  } finally { rmSync(root, { recursive: true, force: true }) }
})
