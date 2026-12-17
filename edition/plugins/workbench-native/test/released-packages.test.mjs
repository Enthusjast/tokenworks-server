import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bundledPackageNames, pausedNotice, readPausedPlugins, readReleasedPackages, releasedNotice } from '../lib/released-packages.js'

async function dirs(t) {
  const root = await mkdtemp(join(tmpdir(), 'tw-released-')), profileDir = join(root, 'profiles', 'desktop'), home = root
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(profileDir, { recursive: true })
  return { profileDir, home }
}
const record = (profileDir, released) => writeFile(join(profileDir, '.tokenworks-released-packages.json'), JSON.stringify({ released }))

test('停用记录：读出合法条目，没有或损坏时为空', async t => {
  const { profileDir } = await dirs(t)
  assert.deepEqual(await readReleasedPackages(profileDir), [])
  await writeFile(join(profileDir, '.tokenworks-released-packages.json'), '{')
  assert.deepEqual(await readReleasedPackages(profileDir), [])
  await record(profileDir, [{ name: '@eduwork/dsh-memory', spec: '^0.2.2', releasedAt: '2026-11-15T08:00:00.000Z' }, { name: 1 }, null, { name: 'x' }, { name: 'y'.repeat(215), releasedAt: 'z' }])
  assert.deepEqual(await readReleasedPackages(profileDir), [{ name: '@eduwork/dsh-memory', releasedAt: '2026-11-15T08:00:00.000Z' }])
})

test('提示：没看过的才列出；看过后同一次停用不再提示，再停用一次又提示', async t => {
  const { profileDir, home } = await dirs(t)
  const notice = releasedNotice({ profileDir, home })
  assert.deepEqual(await notice.pending(), [])
  await notice.acknowledge()
  await record(profileDir, [{ name: '@eduwork/dsh-memory', releasedAt: '2026-11-15T08:00:00.000Z' }])
  assert.deepEqual(await notice.pending(), ['@eduwork/dsh-memory'])
  // 只标看到的：没看到的那个照样提示。
  await notice.acknowledge(['@eduwork/dsh-wechat'])
  assert.deepEqual(await notice.pending(), ['@eduwork/dsh-memory'])
  await notice.acknowledge(['@eduwork/dsh-memory'])
  assert.deepEqual(await notice.pending(), [])
  assert.deepEqual(JSON.parse(await readFile(join(home, '.tokenworks-released-notice.json'), 'utf8')), { seen: ['@eduwork/dsh-memory@2026-11-15T08:00:00.000Z'] })
  await record(profileDir, [{ name: '@eduwork/dsh-memory', releasedAt: '2026-11-20T08:00:00.000Z' }, { name: '@eduwork/dsh-wechat', releasedAt: '2026-11-20T08:00:00.000Z' }])
  assert.deepEqual(await notice.pending(), ['@eduwork/dsh-memory', '@eduwork/dsh-wechat'])
  // 已看过的记录保留，新的一次照样提示。
  await notice.acknowledge(['@eduwork/dsh-wechat'])
  assert.deepEqual(await notice.pending(), ['@eduwork/dsh-memory'])
  assert.equal(JSON.parse(await readFile(join(home, '.tokenworks-released-notice.json'), 'utf8')).seen.length, 2)
})

test('内置包名：产品包本身和它的依赖；读不到时为空', async t => {
  const { home } = await dirs(t)
  const manifest = join(home, 'package.json')
  await writeFile(manifest, JSON.stringify({ name: '@ustc/tokenworks-desktop', dependencies: { '@eduwork/dsh-memory': '0.2.1', '@eduwork/dsh-wechat': '0.1.0' } }))
  assert.deepEqual([...await bundledPackageNames(() => manifest)].sort(), ['@eduwork/dsh-memory', '@eduwork/dsh-wechat', '@ustc/tokenworks-desktop'])
  assert.deepEqual(await bundledPackageNames(() => { throw Object.assign(Error('not found'), { code: 'MODULE_NOT_FOUND' }) }), new Set())
})

test('暂停记录：底座换版本线后暂停的插件，没看过的才提示', async t => {
  const { profileDir, home } = await dirs(t)
  const notice = pausedNotice({ profileDir, home })
  assert.deepEqual(await notice.pending(), [])
  const pausedAt = '2026-12-14T08:00:00.000Z'
  await writeFile(join(profileDir, '.tokenworks-paused-plugins.json'), JSON.stringify({ paused: [
    { name: 'dsh-social-bridge-plugin', pausedAt, from: '0.3', to: '0.4' }, { name: 'dsh-pet', pausedAt }, { name: 2 }, null] }))
  assert.deepEqual(await readPausedPlugins(profileDir), [{ name: 'dsh-social-bridge-plugin', pausedAt }, { name: 'dsh-pet', pausedAt }])
  assert.deepEqual(await notice.pending(), ['dsh-social-bridge-plugin', 'dsh-pet'])
  await notice.acknowledge(['dsh-pet'])
  assert.deepEqual(await notice.pending(), ['dsh-social-bridge-plugin'])
  await writeFile(join(profileDir, '.tokenworks-paused-plugins.json'), '{')
  assert.deepEqual(await notice.pending(), [])
})
