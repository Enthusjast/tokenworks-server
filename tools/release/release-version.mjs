#!/usr/bin/env node
// 标签或版本号 → 构建版本与渠道（GitHub Actions 的构建与发布作业用）。
//
//   node tools/release/release-version.mjs v0.3.4
//   node tools/release/release-version.mjs v0.3.3-test.20261218.1
//   node tools/release/release-version.mjs 0.3.4 --json
//
// 规则与 tools/Build-Runtime.sh 里的上游打包一致：构建版本必须延伸 desktop.lock.json 的 productVersion
// （正式版就是它本身，测试包是 <productVersion>-test.<日期>.<序号>），带 -test. 的走 development 渠道。
// 输出 key=value（可直接 >> "$GITHUB_OUTPUT"）；--json 输出 JSON。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const VERSION = /^0\.(?:2\.2\d\d|3\.[1-9]\d*)(?:-test\.\d{8}\.[1-9]\d*)?$/
const PRODUCT = /^0\.(?:2\.2\d\d|3\.[1-9]\d*)$/

const [input, ...rest] = process.argv.slice(2)
const asJson = rest.includes('--json')

function fail(message) {
  console.error(`release-version: ${message}`)
  process.exit(1)
}

if (input === undefined || rest.some(argument => argument !== '--json')) {
  console.error('用法：node tools/release/release-version.mjs <标签或版本> [--json]')
  process.exit(2)
}

const version = input.startsWith('v') ? input.slice(1) : input
if (!VERSION.test(version)) fail(`版本应为 0.3.x 或 0.3.x-test.<日期>.<序号>：${input}`)

const lock = JSON.parse(readFileSync(fileURLToPath(new URL('../../desktop.lock.json', import.meta.url)), 'utf8'))
if (!PRODUCT.test(lock.productVersion ?? '')) fail(`desktop.lock.json 的 productVersion 不是新底座版本：${lock.productVersion}`)
const base = version.split('-')[0]
if (base !== lock.productVersion) fail(`版本 ${version} 没有延伸 desktop.lock.json 的 productVersion ${lock.productVersion}`)

const channel = version.includes('-') ? 'development' : 'stable'
const result = { tag: `v${version}`, version, channel, prerelease: channel === 'development' }
if (asJson) console.log(JSON.stringify(result))
else for (const [key, value] of Object.entries(result)) console.log(`${key}=${value}`)
