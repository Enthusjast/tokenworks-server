import test from 'node:test'
import assert from 'node:assert/strict'
import { launchSandboxed } from '../lib/launch.js'

const recorder = failures => {
  const calls = []
  return { calls, launch: async options => { calls.push(options); const failure = failures.shift(); if (failure) throw failure; return 'browser' } }
}

test('Chromium is always asked to start with its sandbox', async () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const { calls, launch } = recorder([])
    assert.equal(await launchSandboxed(launch, { headless: true }, { platform }), 'browser')
    assert.deepEqual(calls, [{ headless: true, chromiumSandbox: true }])
  }
})

test('Windows and macOS never fall back to an unsandboxed browser', async () => {
  for (const platform of ['win32', 'darwin']) {
    const { calls, launch } = recorder([new Error('No usable sandbox!')])
    await assert.rejects(launchSandboxed(launch, {}, { platform, warn: () => assert.fail('no warning expected') }), /No usable sandbox/)
    assert.equal(calls.length, 1)
  }
})

test('Linux without a usable sandbox retries once without it and warns once', async () => {
  const warnings = []
  const { calls, launch } = recorder([new Error('browserType.launch: Target page, context or browser has been closed\n[FATAL:zygote_host_impl_linux.cc] No usable sandbox!')])
  assert.equal(await launchSandboxed(launch, { headless: true }, { platform: 'linux', warn: line => warnings.push(line) }), 'browser')
  assert.deepEqual(calls.map(options => options.chromiumSandbox), [true, false])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /sandbox is unavailable/)
  assert.doesNotMatch(warnings[0], /\n/)
})

test('Linux: an unrelated launch failure is not retried, and a second failure is reported', async () => {
  const unrelated = recorder([new Error('Synthetic browser launch failure')])
  await assert.rejects(launchSandboxed(unrelated.launch, {}, { platform: 'linux', warn: () => {} }), /Synthetic/)
  assert.equal(unrelated.calls.length, 1)
  const twice = recorder([new Error('No usable sandbox!'), new Error('executable missing')])
  await assert.rejects(launchSandboxed(twice.launch, {}, { platform: 'linux', warn: () => {} }), /executable missing/)
  assert.equal(twice.calls.length, 2)
})
