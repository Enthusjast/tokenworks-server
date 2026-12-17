import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { installVendorPackage, tarballFiles, vendorPackage } from '../upstream/edition-vendor-packages.mjs'

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'vendor-'))
  t.after(async () => {
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()))
    await rm(dir, { recursive: true, force: true })
  })
  return dir
}

function tarball(entries) {
  const blocks = []
  for (const [path, text] of Object.entries(entries)) {
    const body = Buffer.from(text), header = Buffer.alloc(512)
    header.write(path, 0); header.write('0000644\0', 100); header.write(body.length.toString(8).padStart(11, '0') + '\0', 124)
    header.write('0', 156); header.write('ustar\0', 257)
    blocks.push(header, body, Buffer.alloc((512 - body.length % 512) % 512))
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}
const integrity = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64')
const fake = bytes => async url => { assert.equal(url, 'https://registry.npmjs.org/demo/-/demo-1.2.3.tgz'); return new Response(bytes) }

test('takes only listed files after the integrity matches', async t => {
  const bytes = tarball({ 'package/package.json': '{"name":"demo","version":"1.2.3"}', 'package/dist/a.js': 'A', 'package/LICENSE': 'MIT', 'package/install.js': 'evil' })
  const dir = await fixture(t)
  await installVendorPackage({ name: 'demo', version: '1.2.3', integrity: integrity(bytes), files: ['package.json', 'dist/a.js', 'LICENSE'] }, dir, { fetchImpl: fake(bytes) })
  assert.equal(await readFile(join(dir, 'dist/a.js'), 'utf8'), 'A')
  await assert.rejects(readFile(join(dir, 'install.js')))
})

test('rejects a tarball whose integrity differs', async t => {
  const bytes = tarball({ 'package/package.json': '{"name":"demo","version":"1.2.3"}' })
  const dir = await fixture(t)
  await assert.rejects(installVendorPackage({ name: 'demo', version: '1.2.3', integrity: integrity(Buffer.from('other')), files: ['package.json'] }, dir, { fetchImpl: fake(bytes) }), /integrity mismatch/)
})

test('rejects ranges, traversal and missing files', async () => {
  const ok = { name: 'demo', version: '1.2.3', integrity: integrity(Buffer.from('x')), files: ['a'] }
  assert.throws(() => vendorPackage({ ...ok, version: '^1.2.3' }), /exact version/)
  for (const file of ['../a', '/a', 'a/../../b', 'a\\b']) assert.throws(() => vendorPackage({ ...ok, files: [file] }), /invalid vendor file/)
  const bytes = tarball({ 'package/package.json': '{"name":"demo","version":"1.2.3"}' })
  await assert.rejects(installVendorPackage({ ...ok, integrity: integrity(bytes) }, tmpdir(), { fetchImpl: fake(bytes) }), /a is missing/)
})

test('strips the npm package root from paths', () => {
  const files = tarballFiles(tarball({ 'package/package.json': '{}' }))
  assert.deepEqual([...files.keys()], ['package.json'])
})

test('a vendor package falls back to the mirror when npmjs is unreachable', async t => {
  const bytes = tarball({ 'package/package.json': JSON.stringify({ name: 'demo', version: '1.2.3' }) })
  const dir = await fixture(t)
  const seen = []
  const fetchImpl = async url => {
    seen.push(new URL(url).host)
    if (url.startsWith('https://registry.npmjs.org/')) throw new TypeError('fetch failed')
    return new Response(bytes)
  }
  await installVendorPackage({ name: 'demo', version: '1.2.3', integrity: integrity(bytes), files: ['package.json'] }, dir, { fetchImpl })
  assert.ok(seen.includes('registry.npmmirror.com'))
})

test('a download cut off mid-body also falls back to the mirror', async t => {
  const bytes = tarball({ 'package/package.json': JSON.stringify({ name: 'demo', version: '1.2.3' }) })
  const dir = await fixture(t)
  const fetchImpl = async url => url.startsWith('https://registry.npmjs.org/')
    ? new Response(new ReadableStream({ pull: controller => controller.error(new TypeError('terminated')) }))
    : new Response(bytes)
  await installVendorPackage({ name: 'demo', version: '1.2.3', integrity: integrity(bytes), files: ['package.json'] }, dir, { fetchImpl })
  assert.match(await readFile(join(dir, 'package.json'), 'utf8'), /demo/)
})
