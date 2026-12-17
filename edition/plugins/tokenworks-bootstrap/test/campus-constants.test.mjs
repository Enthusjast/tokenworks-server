// 浏览器端界面由 src/client.ts 打包成 lib/client.js：学校常量直接 import edition/shared/campus.mjs，打包时内联。
// 手写时期 client.js 不能 import，只好另写一份再由这里核对一致；现在改为核对源码确实引用共享常量、没有另写，
// 且入库的产物里内联的就是共享常量的值（产物与源码逐字节一致由 tools/build/build-client-bundles.mjs --check 核对）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as campus from '../lib/campus.mjs'
import { IWAN_URL } from '../lib/campus-network.js'

const USED = ['CAMPUS_CHECK_URL', 'IWAN_URL', 'LLM_PLATFORM_URL', 'PROFILE_ID']
const source = readFileSync(new URL('../src/client.ts', import.meta.url), 'utf8')
const bundle = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

test('界面源码从 edition/shared/campus.mjs 引用学校常量，不另写一份', () => {
  const imported = /^import \{ ([^}]+) \} from '\.\.\/\.\.\/\.\.\/shared\/campus\.mjs'$/m.exec(source)
  assert.ok(imported, 'src/client.ts 没有 import 共享常量')
  assert.deepEqual(imported[1].split(',').map(name => name.trim()).sort(), USED)
  const code = source.replace(/^\s*\/\/.*$/gm, '')
  for (const name of USED) {
    const value = campus[name]
    // 档案 id 是短词，只查字符串字面量；地址查任何出现（含不带结尾斜杠的平台地址）。
    const literals = name === 'PROFILE_ID' ? [`'${value}'`, `"${value}"`, `\`${value}\``] : [value, value.replace(/\/$/, '')]
    assert.equal(literals.some(literal => code.includes(literal)), false, `src/client.ts 又手写了 ${name}（${value}）`)
  }
})

test('入库的界面产物内联的是共享常量的值', () => {
  assert.ok(bundle.includes(JSON.stringify(campus.CAMPUS_CHECK_URL)))
  assert.ok(bundle.includes(JSON.stringify(campus.IWAN_URL)))
  // 平台链接：产物里是共享常量，界面去掉结尾斜杠后使用（与手写时期的链接相同）。
  assert.ok(bundle.includes(JSON.stringify(campus.LLM_PLATFORM_URL)))
  assert.ok(bundle.includes(JSON.stringify(campus.PROFILE_ID)))
})

test('host 端的提示用的就是共享常量', () => {
  assert.equal(IWAN_URL, campus.IWAN_URL)
})
