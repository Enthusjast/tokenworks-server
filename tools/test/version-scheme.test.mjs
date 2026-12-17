// 版本号规则（AGENTS.md「版本与发版」）：前两位跟随 DSH，第三位 = DSH 修订号 × 100 + 本校序号，序号从 1 起。
// 新底座正式版因此是 0.2.2xx（DSH 0.2.2）和 0.3.x（DSH 0.3.0 → 0.3.1 起）。CI、发版脚本和 nightly 都按这条规则放行，
// 这里核对各处写法一致：0.2.2xx 和 0.3.x 放行，0.2.109（旧底座）、0.3.0（序号从 1 起）和带前导零的不放行。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { nightlyBuildVersion } from '../build/desktop-identity.mjs'

const root = new URL('../../', import.meta.url)
const read = path => readFileSync(new URL(path, root), 'utf8')
const accepted = ['0.2.201', '0.2.208', '0.3.1', '0.3.12', '0.3.101']
const refused = ['0.2.109', '0.2.200x', '0.3.0', '0.3.01', '0.4.1', '1.3.1']

test('nightly 版本号接受 0.2.2xx 和 0.3.x 的正式版号', () => {
  const env = { CI_PIPELINE_CREATED_AT: '2026-12-12T08:00:00Z', CI_PIPELINE_IID: '7' }
  for (const version of accepted) assert.equal(nightlyBuildVersion(version, env), `${version}-nightly.20261212.7`)
  for (const version of refused) assert.throws(() => nightlyBuildVersion(version, env), /Invalid nightly version inputs/)
})

test('CI 标签规则、正式构建和发版脚本用同一条版本规则', () => {
  const js = /\^v?0\\\.\(\?:2\\\.2\\d\\d\|3\\\.\[1-9\]\\d\*\)/
  for (const path of ['tools/build/desktop-identity.mjs', 'tools/release/desktop-update-source.mjs', 'tools/release/check-release-docs.mjs', 'ci/stage-nightly-update.mjs']) {
    assert.match(read(path), js, path)
  }
  // 四个标签作业用同一条规则：三个桌面包和一个无头 Runtime 包（build:runtime:linux）。
  assert.equal(read('.gitlab-ci.yml').match(/\$CI_COMMIT_TAG =~ \/\^v0\\\.\(2\\\.2\\d\\d\|3\\\.\[1-9\]\\d\*\)\$\//g)?.length, 4)
  for (const path of ['ci/build-desktop-release.ps1', 'ci/upload-release.ps1']) assert.match(read(path), /\^0\\\.\(2\\\.2\\d\\d\|3\\\.\[1-9\]\\d\*\)/, path)
  for (const path of ['ci/build-desktop-release.sh', 'ci/release-desktop.sh']) assert.match(read(path), /\^0\\\.\(2\\\.2\[0-9\]\[0-9\]\|3\\\.\[1-9\]\[0-9\]\*\)\$/, path)
  const left = ['.gitlab-ci.yml', 'ci/build-desktop-release.ps1', 'ci/build-desktop-release.sh', 'ci/release-desktop.sh', 'ci/stage-nightly-update.mjs',
    'ci/upload-release.ps1', 'tools/release/check-release-docs.mjs', 'tools/build/desktop-identity.mjs', 'tools/release/desktop-update-source.mjs']
    .filter(path => /0\\\.2\\\.2(\\d\\d|\[0-9\]\[0-9\])(?!\|)/.test(read(path).replace(/0\\\.\(\?:?2\\\.2(\\d\\d|\[0-9\]\[0-9\])\|/g, '')))
  assert.deepEqual(left, [], '还有只认 0.2.2xx 的写法')
})

test('desktop.lock.json 的 productVersion 符合规则', () => {
  const { productVersion } = JSON.parse(read('desktop.lock.json'))
  assert.match(productVersion, /^0\.(?:2\.2\d\d|3\.[1-9]\d*)$/)
})
