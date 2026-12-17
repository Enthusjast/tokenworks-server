// edition/shared/campus.mjs（审计 1215 R4）：学校常量只在这里定义一份。
// 自研插件不能再手写这些地址，改为从 ./campus.mjs 引用（界面源码 src/client.ts 打包时内联）；
// edition/distribution.json 的插件配置在这里核对与共享常量一致。界面打包产物 lib/client.js 不在扫描范围内。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as campus from '../../edition/shared/campus.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const distribution = JSON.parse(readFileSync(join(ROOT, 'edition/distribution.json'), 'utf8'))
const plugin = id => distribution.plugins.find(row => row.id === id)

function sourceFiles(directory) {
  const files = []
  const walk = folder => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name)
      if (statSync(path).isDirectory()) { if (!['node_modules', 'test', 'vendor'].includes(name)) walk(path) }
      else if (/\.(?:m?js|ts|tsx)$/.test(name) && name !== 'client.js') files.push(path)
    }
  }
  walk(directory)
  return files
}
const pluginText = name => ['lib', 'src'].flatMap(part => {
  try { return sourceFiles(join(ROOT, 'edition/plugins', name, part)) } catch { return [] }
}).map(file => readFileSync(file, 'utf8')).join('\n')

test('edition/distribution.json 的学校地址与共享常量一致', () => {
  const bootstrap = plugin('tokenworks-bootstrap').config
  assert.equal(bootstrap.bootstrapUrl, campus.BOOTSTRAP_URL)
  assert.equal(bootstrap.bootstrapOidc.issuer, campus.OIDC_ISSUER)
  assert.equal(bootstrap.profileId, campus.PROFILE_ID)
  assert.deepEqual(plugin('enterprise-oidc').config.authorizedOrigins, [campus.ID_ORIGIN])
  assert.ok(campus.BOOTSTRAP_URL.startsWith(`${campus.ID_ORIGIN}/`))
  assert.ok(campus.OIDC_ISSUER.startsWith(`${campus.ID_ORIGIN}/`))
  assert.ok(campus.CAMPUS_CHECK_URL.startsWith(`${campus.ID_ORIGIN}/`))
  assert.ok(new URL(campus.ID_ORIGIN).hostname.endsWith(campus.GATEWAY_HOST_SUFFIX))
})

// 主机名、域名后缀、档案 id 也会出现在提示文案里（如「mail.ustc.edu.cn」），只查写成字符串字面量的。
const QUOTED_ONLY = new Set(['PROFILE_ID', 'GATEWAY_HOST_SUFFIX', 'MAIL_HOST'])
const USING_CAMPUS = ['tokenworks-bootstrap', 'tokenworks-mail-guard', 'tokenworks-models', 'tokenworks-remote']

test('改用共享常量的插件不再手写学校地址', () => {
  for (const name of USING_CAMPUS) {
    const text = pluginText(name).replace(/^\s*\/\/.*$/gm, '')
    for (const [key, value] of Object.entries(campus)) {
      const written = QUOTED_ONLY.has(key) ? [`'${value}'`, `"${value}"`, `\`${value}\``].some(literal => text.includes(literal)) : text.includes(value)
      assert.equal(written, false, `${name} 又手写了 ${key}（${value}），改为从 ./campus.mjs 引用`)
    }
  }
})

test('共享常量之间的关系', () => {
  assert.equal(campus.BOOTSTRAP_URL, `${campus.AI_API_URL}/bootstrap`)
  assert.ok(campus.AI_API_URL.startsWith(`${campus.ID_ORIGIN}/`))
  assert.equal(new URL(campus.IWAN_URL).hostname, campus.MAIL_HOST)
  assert.ok(campus.MAIL_HOST.endsWith(campus.GATEWAY_HOST_SUFFIX))
})

test('自研插件源码里出现的 id.ustc.edu.cn 地址都以共享常量开头', () => {
  const known = [`${campus.AI_API_URL}/`, campus.OIDC_ISSUER, campus.CAMPUS_CHECK_URL]
  for (const name of readdirSync(join(ROOT, 'edition/plugins')).filter(name => name.startsWith('tokenworks-') || name === 'workbench-native')) {
    for (const [url] of pluginText(name).matchAll(/https:\/\/id\.ustc\.edu\.cn[^'"`\s)]*/g)) {
      assert.ok(url === campus.ID_ORIGIN || known.some(prefix => url.startsWith(prefix)), `${name}: ${url} 不在 edition/shared/campus.mjs 的地址之下`)
    }
  }
})
