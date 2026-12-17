// 学校邮箱的常量：tokenworks-mail-guard 里只有 lib/school-mail.js 一份（发信拦截、学校邮箱预设、设置页共用），
// 另有一份在 edition/distribution.json 给 dsh-mail-assistant 的补丁里。这里核对插件导出的就是那一份、
// 插件里没有再写一份，以及 distribution.json 与它一致；改一处忘了另一处时检查不通过。
// 0.3.3 前 mail-guard 与 mail-defaults 是两个插件，各有一份，第一项测试核对的是两份一致。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as defaults from '../../edition/plugins/tokenworks-mail-guard/lib/school-mail.js'
import * as guard from '../../edition/plugins/tokenworks-mail-guard/lib/index.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const plugin = join(root, 'edition/plugins/tokenworks-mail-guard')

test('mail-guard 的学校邮箱、服务器和设置命名空间只有 school-mail.js 一份', () => {
  assert.equal(guard.MAIL_NS, defaults.MAIL_NS)
  assert.equal(guard.SCHOOL_HOST, defaults.SCHOOL_HOST)
  assert.equal(guard.SCHOOL_MAIL.source, defaults.SCHOOL_MAIL.source)
  assert.equal(guard.SCHOOL_MAIL.flags, defaults.SCHOOL_MAIL.flags)
  // 同一个对象，不是另写的一份。
  assert.equal(guard.SCHOOL_MAIL, defaults.SCHOOL_MAIL)
  assert.equal(guard.SCHOOL_SERVERS, defaults.SCHOOL_SERVERS)
  for (const file of ['lib/guard.js', 'lib/defaults.js', 'lib/index.js', 'src/client.ts']) {
    const text = readFileSync(join(plugin, file), 'utf8')
    assert.doesNotMatch(text, /=\s*'dsh-mail-assistant'/, `${file} 另写了设置命名空间`)
    assert.doesNotMatch(text, /=\s*'mail\.ustc\.edu\.cn'/, `${file} 另写了学校邮件服务器`)
    assert.ok(!text.includes(defaults.SCHOOL_MAIL.source), `${file} 另写了学校邮箱格式`)
  }
})

test('distribution.json 给邮件助手的预设服务器与 mail-guard 的 school-mail.js 一致', () => {
  const distribution = JSON.parse(readFileSync(join(root, 'edition/distribution.json'), 'utf8'))
  const row = distribution.patches.find(patch => patch.id === defaults.MAIL_NS)
  assert.ok(row, `distribution.json 缺少 ${defaults.MAIL_NS} 补丁`)
  for (const [key, value] of Object.entries(defaults.SCHOOL_SERVERS)) assert.equal(row.config[key], value, key)
})
