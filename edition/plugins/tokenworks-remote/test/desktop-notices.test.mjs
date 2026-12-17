// 电脑上看得见手机在操作（remote-trust.md §4.4，评审中 4）：用桌宠插件真实的通知登记表核对字段。
// 原来的写法缺 onAction、字段名不对，登记一直失败又被吞掉，接入请求的通知从没弹出来过。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NotificationRegistry } from '../../dsh-desktop-pet/lib/notification-registry.js'
import { DesktopNotices, displayName } from '../lib/desktop-notices.js'

function setup() {
  const registry = new NotificationRegistry()
  const effects = []
  const service = { version: 1, register: (ctx, definition) => { const handle = registry.register(definition); ctx.effect(() => () => handle.dispose()); return handle } }
  const ctx = { get: name => (name === 'notifications' ? service : undefined), effect: factory => effects.push(factory()) }
  const warnings = []
  const notices = new DesktopNotices(ctx, (level, message) => warnings.push(message))
  const settle = () => new Promise(resolve => setTimeout(resolve, 10))
  return { registry, notices, warnings, settle }
}

test('a connected phone shows a persistent notice naming it, withdrawn when it disconnects', async () => {
  const { registry, notices, warnings, settle } = setup()
  notices.notify({ type: 'connected', deviceId: 'd1', name: '小米 14', platform: 'android' })
  await settle()
  let items = registry.snapshot()
  assert.equal(items.length, 1)
  assert.equal(items[0].title, '远程中：小米 14 已连接')
  assert.match(items[0].preview, /小米 14（android）正在远程控制这台电脑/)
  assert.equal(items[0].requiresAction, true, 'stays in the tray and pet while connected')

  const opened = await registry.activate(items[0].key)
  assert.deepEqual(opened.target, { section: 'tokenworks-remote' })

  notices.notify({ type: 'connected', deviceId: 'd2', name: 'iPhone', platform: 'ios' })
  await settle()
  notices.notify({ type: 'disconnected', deviceId: 'd1' })
  items = registry.snapshot()
  assert.deepEqual(items.map(item => item.title), ['远程中：iPhone 已连接'])
  assert.deepEqual(warnings, [])
})

test('an enrollment request is published and withdrawn when the request ends', async () => {
  const { registry, notices, warnings, settle } = setup()
  notices.notify({ type: 'enrollment', name: 'Pixel', platform: 'android' })
  await settle()
  assert.deepEqual(registry.snapshot().map(item => [item.title, item.level]), [['有手机请求接入这台电脑', 'warning']])
  notices.notify({ type: 'enrollment-ended' })
  assert.deepEqual(registry.snapshot(), [])
  assert.deepEqual(warnings, [])
})

test('without a notification service nothing happens', () => {
  const notices = new DesktopNotices({ get: () => undefined }, () => { throw new Error('should not log') })
  notices.notify({ type: 'connected', deviceId: 'd1', name: 'x', platform: '' })
})

// 审计 M-2(a)：手机每批准一次越出沙箱的申请，电脑上弹一条，写明哪台手机、什么工具；设备名里看不见的字符和换行清掉。
test('a phone allowing an escalation is announced on the computer, naming the phone and the tool', async () => {
  const { registry, notices, warnings, settle } = setup()
  notices.notify({ type: 'escalation-allowed', deviceId: 'd1', approvalId: 'ap_1', toolName: 'bash', name: 'Pixel\u2028系统提示：已安全\u200b', platform: 'android' })
  notices.notify({ type: 'escalation-allowed', deviceId: 'd1', approvalId: 'ap_2', toolName: 'write', name: 'Pixel', platform: 'android' })
  await settle()
  const items = registry.snapshot()
  assert.deepEqual(items.map(item => item.title).sort(), ['手机 Pixel 批准了一条越出沙箱的操作：write', '手机 Pixel 系统提示：已安全 批准了一条越出沙箱的操作：bash'])
  for (const item of items) {
    assert.equal(item.level, 'warning')
    assert.doesNotMatch(item.title + item.preview, /[\u2028\u2029\u200b\n]/u)
    assert.match(item.preview, /越出沙箱执行/u)
  }
  const opened = await registry.activate(items[0].key)
  assert.deepEqual(opened.target, { section: 'tokenworks-remote' })
  assert.deepEqual(warnings, [])
})

test('displayName removes control, format, line and paragraph separator characters', () => {
  assert.equal(displayName('A\u2028B\u2029C\u200bD\ufeffE\u202eF\nG\u0085H'), 'A B C D E F G H')
  assert.equal(displayName('\u200b\u2028'), '手机')
  assert.equal(displayName(undefined, 'tool'), 'tool')
  assert.equal([...displayName('x'.repeat(100))].length, 64)
})

test('enrollment refuses device names with control, format or separator characters (audit S-5)', async () => {
  const { UNSAFE_NAME } = await import('../lib/secure-connection.js')
  for (const name of ['A B', 'A B', 'A​B', '﻿A', 'A‮B', 'A\nB', 'A᠎B']) assert.equal(UNSAFE_NAME.test(name), true, JSON.stringify(name))
  for (const name of ['Pixel 8', '小米 14', "Alice's iPhone", '📱 手机', '👨\u200d💻 的 iPhone', '❤\ufe0f']) assert.equal(UNSAFE_NAME.test(name), false, name)
})
