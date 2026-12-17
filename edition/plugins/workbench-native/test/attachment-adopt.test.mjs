import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { adoptImportedAttachments } from '../lib/attachment-adopt.js'

const sha = text => createHash('sha256').update(text).digest('hex')
async function put(root, store, text, name) {
  const hash = sha(text), dir = join(root, 'v1', store, hash.slice(0, 2), ...(name ? [hash] : []))
  await mkdir(dir, { recursive: true }); await writeFile(join(dir, name ?? hash), text)
  return join('v1', store, hash.slice(0, 2), hash, ...(name ? [name] : []))
}

test('导入的图片和文件附件进入附件库：按内容哈希合并，不覆盖已有，损坏和链接不收，重复运行不再改动', async t => {
  const home = await mkdtemp(join(tmpdir(), 'tw-adopt-')); t.after(() => rm(home, { recursive: true, force: true }))
  const attachments = join(home, 'attachments'), imported = join(attachments, 'imports', 'abcdef0123456789')
  const image = await put(imported, 'objects', 'image bytes')
  const object = await put(imported, 'file-objects', 'file bytes')
  const named = await put(imported, 'files', 'file bytes', '报告.pdf')
  // 第二个来源带同一张图，另有一份内容与名字不符的坏文件。
  const other = join(attachments, 'imports', '0123456789abcdef')
  await put(other, 'objects', 'image bytes')
  const damaged = sha('expected'); await mkdir(join(other, 'v1', 'objects', damaged.slice(0, 2)), { recursive: true })
  await writeFile(join(other, 'v1', 'objects', damaged.slice(0, 2), damaged), 'something else')
  // 附件库里已有的对象保持原样。
  const kept = await put(attachments, 'objects', 'already here')
  await mkdir(join(imported, 'v1', 'tmp'), { recursive: true }); await writeFile(join(imported, 'v1', 'tmp', 'leftover'), 'x')

  assert.equal(await adoptImportedAttachments(home), 3)
  assert.equal(await readFile(join(attachments, image), 'utf8'), 'image bytes')
  assert.equal(await readFile(join(attachments, object), 'utf8'), 'file bytes')
  assert.equal(await readFile(join(attachments, named), 'utf8'), 'file bytes')
  assert.equal(await readFile(join(attachments, kept), 'utf8'), 'already here')
  assert.deepEqual((await readdir(join(attachments, 'v1'))).sort(), ['file-objects', 'files', 'objects'])
  assert.equal((await readdir(join(attachments, 'v1', 'objects', damaged.slice(0, 2))).catch(() => [])).includes(damaged), false)
  // 导入时留下的副本不动，没有遗留临时文件，并写入已接管标记以避免每次启动重复遍历。
  assert.equal(await readFile(join(imported, image), 'utf8'), 'image bytes')
  assert.equal(await readFile(join(imported, '.adopted-v1'), 'utf8'), '1\n')
  assert.equal((await readdir(attachments, { recursive: true })).some(name => name.endsWith('.tmp')), false)
  assert.equal(await adoptImportedAttachments(home), 0)
  // 已标记来源在下次启动时不再重新扫描；若新增未接管对象但未清除标记则直接跳过。
  await put(imported, 'objects', 'late file after adoption')
  assert.equal(await adoptImportedAttachments(home), 0)
})

test('没有导入过、或导入目录是链接时什么都不做', async t => {
  const home = await mkdtemp(join(tmpdir(), 'tw-adopt-')); t.after(() => rm(home, { recursive: true, force: true }))
  assert.equal(await adoptImportedAttachments(home), 0)
  const outside = await mkdtemp(join(tmpdir(), 'tw-adopt-out-')); t.after(() => rm(outside, { recursive: true, force: true }))
  await put(join(outside, 'source'), 'objects', 'outside bytes')
  await mkdir(join(home, 'attachments'), { recursive: true })
  await symlink(outside, join(home, 'attachments', 'imports'), 'junction')
  assert.equal(await adoptImportedAttachments(home), 0)
  assert.deepEqual(await readdir(join(home, 'attachments')), ['imports'])
})
