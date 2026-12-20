// 多实例布局（§4.1）：默认实例的路径与单实例时一模一样；命名实例的版本目录、数据、状态、配置各归各的。
import test from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import path from 'node:path'
import { Writable } from 'node:stream'
import { run } from '../../edition/runtime/cli/lib/cli.mjs'
import { unit, unitName } from '../../edition/runtime/cli/lib/commands/service.mjs'
import { setOutput } from '../../edition/runtime/cli/lib/output.mjs'
import { DEFAULT_INSTANCE_ID, instanceIdOf, resolve } from '../../edition/runtime/cli/lib/paths.mjs'

const base = { XDG_DATA_HOME: '/x/data', XDG_STATE_HOME: '/x/state', XDG_CONFIG_HOME: '/x/config' }

test('默认实例的布局与单实例时完全一样', () => {
  const layout = resolve({ ...base })
  assert.equal(layout.instanceId, DEFAULT_INSTANCE_ID)
  assert.equal(layout.prefix, path.join(homedir(), '.local', 'tokenworks'))
  assert.equal(layout.dataHome, '/x/data/tokenworks-runtime')
  assert.equal(layout.stateHome, '/x/state/tokenworks-runtime')
  assert.equal(layout.configFile, '/x/config/tokenworks/runtime.json')
  assert.equal(layout.stateFile, '/x/state/tokenworks-runtime/runtime.json')
})

test('命名实例：版本目录、数据、状态、配置各归各的', () => {
  const layout = resolve({ ...base, TOKENWORKS_INSTANCE: 'alice-1' })
  assert.equal(layout.instanceId, 'alice-1')
  assert.equal(layout.prefix, path.join(homedir(), '.local', 'tokenworks', 'instances', 'alice-1'))
  assert.equal(layout.dataHome, '/x/data/tokenworks-runtime/alice-1')
  assert.equal(layout.stateHome, '/x/state/tokenworks-runtime/alice-1')
  assert.equal(layout.configFile, '/x/config/tokenworks/alice-1.json')
  // 两个实例的状态文件、锁、API 套接字都不相交。
  const plain = resolve({ ...base })
  assert.notEqual(layout.stateFile, plain.stateFile)
  assert.notEqual(layout.apiSocket, plain.apiSocket)
  assert.notEqual(layout.connectorSocket, plain.connectorSocket)
  assert.notEqual(layout.apiTokensFile, plain.apiTokensFile)
})

test('显式前缀原样使用，实例编号只分段数据、状态与配置', () => {
  const layout = resolve({ ...base, TOKENWORKS_INSTANCE: 'bob', TOKENWORKS_PREFIX: '/srv/bob' })
  assert.equal(layout.prefix, '/srv/bob')
  assert.equal(layout.current, '/srv/bob/current')
  assert.equal(layout.stateHome, '/x/state/tokenworks-runtime/bob')
})

test('实例编号不合法就拒绝（编号要进目录名，不能有路径穿越）', () => {
  for (const id of ['../evil', 'a/b', 'A', 'x'.repeat(33), ' ', 'a_b', '-a', 'a.b', 'a b']) {
    assert.throws(() => instanceIdOf({ TOKENWORKS_INSTANCE: id }), error => error.code === 'invalid-instance', id)
    assert.throws(() => resolve({ ...base, TOKENWORKS_INSTANCE: id }), error => error.code === 'invalid-instance', id)
  }
  assert.equal(instanceIdOf({}), DEFAULT_INSTANCE_ID)
  assert.equal(instanceIdOf({ TOKENWORKS_INSTANCE: '' }), DEFAULT_INSTANCE_ID)
  assert.equal(instanceIdOf({ TOKENWORKS_INSTANCE: 'a1-b2' }), 'a1-b2')
})

test('systemd 单元：默认实例沿用旧名，命名实例各占一个单元并带上编号', () => {
  const plain = resolve({ ...base })
  assert.equal(unitName(plain), 'tokenworks.service')
  assert.match(unit(plain), /^ExecStart=.*start --foreground$/m)
  assert.doesNotMatch(unit(plain), /TOKENWORKS_INSTANCE/)
  const named = resolve({ ...base, TOKENWORKS_INSTANCE: 'alice-1', TOKENWORKS_PREFIX: '/srv/alice' })
  assert.equal(unitName(named), 'tokenworks-alice-1.service')
  const text = unit(named)
  assert.match(text, /^Environment=TOKENWORKS_INSTANCE=alice-1$/m)
  assert.match(text, /^ExecStart=\/srv\/alice\/current\/bin\/tokenworks start --foreground$/m)
})

test('CLI 的 --instance 写进环境（命令与监督进程都按它解析布局），编号写错在入口就拒绝', async () => {
  const saved = process.env.TOKENWORKS_INSTANCE
  const chunks = []
  const stream = new Writable({ write(chunk, _encoding, done) { chunks.push(String(chunk)); done() } })
  setOutput({ out: stream, err: stream })
  try {
    // 没有连接器在跑：命令按编号解析布局后找不到套接字（退出码 2），编号已经进了环境。
    assert.equal(await run(['connector', 'status', '--instance', 'alice-1']), 2)
    assert.equal(process.env.TOKENWORKS_INSTANCE, 'alice-1')
    assert.match(chunks.at(-1), /找不到连接器套接字/)
    assert.equal(await run(['connector', 'status', '--instance=../evil', '--json']), 1)
    assert.equal(JSON.parse(chunks.at(-1)).error.code, 'invalid-instance')
    // --json 写在前面：写在 --instance 后面会被当成它的值。
    assert.equal(await run(['connector', 'status', '--json', '--instance']), 1)
    assert.equal(JSON.parse(chunks.at(-1)).error.code, 'usage')
  } finally {
    setOutput()
    if (saved === undefined) delete process.env.TOKENWORKS_INSTANCE
    else process.env.TOKENWORKS_INSTANCE = saved
  }
})
