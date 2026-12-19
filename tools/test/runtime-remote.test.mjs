// 手机远程的确认中心、审批与事件流（§10.4、§10.5、§9.1）：
// remote pending/confirm/cancel 按序号、approvals list|allow|deny、watch。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cli, freePort, installation } from './fixtures/runtime-installation.mjs'

const PASSPHRASE = 'owner-passphrase\n'

async function started(env = {}) {
  const fixture = installation()
  const port = await freePort()
  const result = cli(fixture, ['start', '--port', String(port)], { mode: 'remote', env })
  assert.equal(result.status, 0, result.stderr)
  return fixture
}

test('the confirmation centre lists every kind with an index, and confirm/cancel work by index', async () => {
  const fixture = await started()
  try {
    const listed = JSON.parse(cli(fixture, ['remote', 'pending', '--json']).stdout)
    assert.deepEqual(listed.pending.map(item => [item.index, item.type, item.id]), [
      [1, 'enrollment', 'dev-1'], [2, 'owner-confirm', 'oc-1'], [3, 'approval', 'ap-1'],
    ])
    const human = cli(fixture, ['remote', 'pending']).stdout
    assert.match(human, /1\. \[设备接入\] Pixel（需要 owner 口令）/)
    assert.match(human, /3\. \[审批\] 运行命令/)

    // 口令不对不确认；序号必须是从 1 开始的数字，长编号不行。
    const wrong = cli(fixture, ['remote', 'confirm', '2', '--json'], { input: 'nope\n' })
    assert.equal(wrong.status, 1)
    assert.equal(JSON.parse(wrong.stdout).error.code, 'confirm-rejected')
    assert.equal(cli(fixture, ['remote', 'confirm', 'oc-1']).status, 1)

    // 取消第 1 项之后，序号跟着列表走：现在的第 1 项是刚才的 owner 确认。
    const cancelled = JSON.parse(cli(fixture, ['remote', 'cancel', '1', '--json']).stdout)
    assert.deepEqual([cancelled.type, cancelled.id, cancelled.outcome], ['enrollment', 'dev-1', 'cancelled'])
    const confirmed = JSON.parse(cli(fixture, ['remote', 'confirm', '1', '--json'], { input: PASSPHRASE }).stdout)
    assert.deepEqual([confirmed.type, confirmed.id, confirmed.outcome], ['owner-confirm', 'oc-1', 'confirmed'])
    assert.deepEqual(JSON.parse(cli(fixture, ['remote', 'pending', '--json']).stdout).pending.map(item => item.id), ['ap-1'])
    assert.equal(cli(fixture, ['remote', 'cancel', '9', '--json']).status, 1)
  } finally { fixture.cleanup() }
})

test('approvals: ordinary ones need no passphrase, privileged ones do', async () => {
  const fixture = await started()
  try {
    const items = JSON.parse(cli(fixture, ['approvals', 'list', '--json']).stdout).approvals
    assert.deepEqual(items.map(item => [item.id, item.privileged]), [['ap-1', false], ['ap-2', true]])
    assert.match(cli(fixture, ['approvals', 'list']).stdout, /ap-2.*（提权：需要 owner 口令）/)

    const allowed = JSON.parse(cli(fixture, ['approvals', 'allow', 'ap-1', '--json']).stdout)
    assert.deepEqual([allowed.id, allowed.outcome], ['ap-1', 'allowed'])

    // 提权审批：Host 先拒绝，命令才问口令；口令不对还是拒绝。
    const wrong = cli(fixture, ['approvals', 'allow', 'ap-2', '--json'], { input: 'nope\n' })
    assert.equal(wrong.status, 1)
    assert.equal(JSON.parse(wrong.stdout).error.code, 'confirm-rejected')
    const right = JSON.parse(cli(fixture, ['approvals', 'allow', 'ap-2', '--json'], { input: PASSPHRASE }).stdout)
    assert.deepEqual([right.id, right.outcome], ['ap-2', 'allowed'])

    // 处理过的不能再处理；拒绝不需要口令。
    assert.equal(cli(fixture, ['approvals', 'deny', 'ap-1']).status, 1)
    assert.equal(cli(fixture, ['approvals', 'nope']).status, 1)
  } finally { fixture.cleanup() }
})

test('watch prints the state once and then the events as they arrive', async () => {
  const fixture = await started({ FAKE_HOST_WATCH_EVENTS: '4' })
  try {
    const once = cli(fixture, ['watch', '--once', '--json'])
    assert.equal(once.status, 0, once.stderr)
    const first = once.stdout.trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(first.map(line => line.type), ['state'])
    assert.equal(first[0].state.channel.channel, 'off')

    // 跟随：每次启动先给一次状态，之后按 seq 增量取事件，状态没变不再重复；到时间正常结束。
    const followed = cli(fixture, ['watch', '--json', '--timeout', '1', '--interval', '200'])
    assert.equal(followed.status, 0, followed.stderr)
    const lines = followed.stdout.trim().split('\n').map(line => JSON.parse(line))
    const events = lines.filter(line => line.type === 'event').map(line => line.event)
    assert.equal(events.length, 2)
    assert.ok(events.every(event => event.type === 'owner-confirm.requested'))
    assert.ok(events[0].seq < events[1].seq)
    assert.equal(lines.filter(line => line.type === 'state').length, 1)
    assert.equal(cli(fixture, ['watch', '--since', 'x']).status, 1)
  } finally { fixture.cleanup() }
})
