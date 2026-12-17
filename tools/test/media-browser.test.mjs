import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm, access } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { prepareMediaBrowser } from '../build/prepare-studio-resources.mjs'

// 与 prepare-studio-resources.mjs 按平台选的同一条锁定记录（Windows 在顶层，Linux、Mac 各在子项里）。
// 原先 Mac 上选成了 Windows 的那条，缓存文件名对不上，第一项会真的去下载、第二项则什么也没核对。
const assetOf = lock => process.platform === 'linux' ? lock.linuxX64 : process.platform === 'darwin' ? lock.macArm64 : lock

test('a modified cached browser archive is rejected before extraction', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenworks-browser-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const lock = JSON.parse(await readFile(new URL('../../edition/desktop/media-browser.lock.json', import.meta.url), 'utf8'))
  await writeFile(join(directory, assetOf(lock).sha256), 'modified archive')
  const destination = join(directory, 'browser')
  await assert.rejects(prepareMediaBrowser(destination, directory), /SHA-256 mismatch/)
  await assert.rejects(access(destination), { code: 'ENOENT' })
})

test('unexpected downloaded bytes never enter the resource cache', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenworks-browser-download-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const lock = JSON.parse(await readFile(new URL('../../edition/desktop/media-browser.lock.json', import.meta.url), 'utf8'))
  t.mock.method(globalThis, 'fetch', async () => new Response('wrong download'))
  await assert.rejects(prepareMediaBrowser(join(directory, 'browser'), directory), /SHA-256 mismatch/)
  await assert.rejects(access(join(directory, assetOf(lock).sha256)), { code: 'ENOENT' })
})
