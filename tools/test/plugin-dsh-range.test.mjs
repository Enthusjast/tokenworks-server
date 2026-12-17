// 每个随包插件声明的 DSH 版本范围必须包含 desktop.lock.json 锁定的内核版本。
//
// DSH 在安装时和 profile 启动时都按这条规则判定（官方 app-boot compatibility-preflight.ts、
// plugin-compatibility.ts）：包自己的 engines.dsh 单独决定；没有 engines.dsh 时，每个
// @deepseek-ai/dsh 或 @deepseek-ai/dsh-* peer 都要满足；预发布版本参与比较。不满足的插件行
// 被直接停用，内置插件也一样。所以换内核时只改 desktop.lock.json 的 version 会让一批插件
// 整体不加载，这个检查在改 lock 的同一个提交里就会失败。
//
// 例外：某个插件的上游新版已只支持下一个内核（例如回退插件 0.28 要求 >=0.3.0-rc.1），
// 而它和换内核的提交分在两个分支上时，在 PENDING_CORE 里按「当前 lock 版本」登记。lock 一改，
// 这些登记就不再生效，并且过期的登记本身会让检查失败，提醒删掉。
//
// NEXT_CORE 是正在准备的下一个内核。在它之前，所有插件也必须接受它，免得换内核时才发现。
// 换完内核（lock.version === NEXT_CORE）后，把 NEXT_CORE 改成再下一个要准备的版本或删掉这一段。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const lock = JSON.parse(readFileSync(join(root, 'desktop.lock.json'), 'utf8'))
const plugins = join(root, 'edition/plugins')

// 内核已是 0.3.0-rc.3，暂无正在准备的下一个内核；准备时填上版本号。
const NEXT_CORE = undefined
// 当前没有只支持下一个内核的插件。登记格式：{ '<lock 版本>': { '<包名>': '原因' } }
const PENDING_CORE = {}

function parse(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version)
  if (!match) throw new Error(`not a semantic version: ${version}`)
  return { main: match.slice(1, 4).map(Number), pre: match[4] === undefined ? [] : match[4].split('.') }
}

/** semver 的比较规则：先比主版本号，正式版高于同号的预发布版，预发布标识逐段比较。 */
export function compare(a, b) {
  const x = parse(a), y = parse(b)
  for (let i = 0; i < 3; i++) if (x.main[i] !== y.main[i]) return x.main[i] - y.main[i]
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i]
    if (p === undefined) return -1
    if (q === undefined) return 1
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q)
    if (pn && qn && Number(p) !== Number(q)) return Number(p) - Number(q)
    if (pn !== qn) return pn ? -1 : 1
    if (p !== q) return p < q ? -1 : 1
  }
  return 0
}

/**
 * 只认显式写法：精确版本，或 >=、>、<=、< 组成的区间，用 || 连接。
 * ^、~、x 这类简写在这里直接报错：随包插件的范围要一眼看得出包含哪些内核。
 */
export function satisfies(version, range) {
  if (!range.trim()) return false
  return range.split('||').some(set => set.trim().split(/\s+/).every(part => {
    const match = /^(>=|<=|>|<|=)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(part)
    if (!match) throw new Error(`unsupported range part "${part}" in "${range}"; write it as >=a <b`)
    const order = compare(version, match[2])
    return { '>=': order >= 0, '>': order > 0, '<=': order <= 0, '<': order < 0, '=': order === 0, undefined: order === 0 }[match[1]]
  }))
}

/** 与官方 plugin-compatibility.ts 相同：engines.dsh 优先，否则看全部 DSH peer。 */
export function requirements(manifest) {
  if (manifest.engines && Object.hasOwn(manifest.engines, 'dsh')) return { 'engines.dsh': manifest.engines.dsh }
  return Object.fromEntries(Object.entries(manifest.peerDependencies ?? {})
    .filter(([name, range]) => (name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')) && !range.startsWith('workspace:')))
}

const manifests = readdirSync(plugins)
  .filter(name => existsSync(join(plugins, name, 'package.json')))
  .map(name => ({ dir: name, manifest: JSON.parse(readFileSync(join(plugins, name, 'package.json'), 'utf8')) }))

function unmet(version, manifest) {
  return Object.entries(requirements(manifest)).filter(([, range]) => !satisfies(version, range))
}

test('the comparator follows semver prerelease ordering', () => {
  assert.ok(satisfies('0.3.0-rc.1', '>=0.3.0-0 <0.4.0-0'))
  assert.ok(satisfies('0.2.2-rc.5', '>=0.2.2-rc.5 <0.4.0-0'))
  assert.ok(!satisfies('0.3.0-rc.1', '>=0.2.2-rc.1 <0.3.0-0'))
  assert.ok(!satisfies('0.2.2-rc.5', '>=0.3.0-rc.1 <0.4.0-0'))
  assert.ok(satisfies('0.2.2-rc.5', '0.2.2-rc.5'))
  assert.ok(!satisfies('0.2.2-rc.10', '0.2.2-rc.5'))
  assert.ok(compare('0.2.2-rc.10', '0.2.2-rc.5') > 0)
  assert.ok(compare('0.3.0', '0.3.0-rc.1') > 0)
  assert.throws(() => satisfies('0.3.0', '^0.3.0'), /unsupported/)
})

test(`every bundled plugin accepts the locked DSH ${lock.version}`, () => {
  const pending = PENDING_CORE[lock.version] ?? {}
  const failures = []
  for (const { dir, manifest } of manifests) {
    const missing = unmet(lock.version, manifest)
    if (Object.hasOwn(pending, manifest.name)) {
      if (!missing.length) failures.push(`${dir}: accepts ${lock.version} now; remove its PENDING_CORE entry`)
      continue
    }
    if (missing.length) failures.push(`${dir} (${manifest.name}): ${missing.map(([key, range]) => `${key} "${range}"`).join(', ')}`)
  }
  for (const name of Object.keys(pending)) {
    if (!manifests.some(({ manifest }) => manifest.name === name)) failures.push(`PENDING_CORE names ${name}, which is not bundled`)
  }
  assert.deepEqual(failures, [])
})

test('PENDING_CORE only names the locked version', () => {
  const stale = Object.keys(PENDING_CORE).filter(version => version !== lock.version)
  assert.deepEqual(stale, [], 'desktop.lock.json moved on: delete these PENDING_CORE entries')
})

test(`every bundled plugin already accepts the next core ${NEXT_CORE ?? '(none planned)'}`, { skip: NEXT_CORE === undefined || NEXT_CORE === lock.version }, () => {
  const failures = manifests.flatMap(({ dir, manifest }) => {
    const missing = unmet(NEXT_CORE, manifest)
    return missing.length ? [`${dir}: ${missing.map(([key, range]) => `${key} "${range}"`).join(', ')}`] : []
  })
  assert.deepEqual(failures, [])
})
