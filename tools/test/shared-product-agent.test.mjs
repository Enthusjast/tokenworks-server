// edition/shared/product-agent.mjs（审计 1215 R4）：此前各份解析之间的差异场景。
//   - remote productVersion：只认 TokenWorks/，版本部分用 .+（任意字符），再取纯数字；
//   - failure-report appVersion：任意产品名，版本只含 [0-9A-Za-z.+-]，取完整版本；
//   - remote productAgent、bootstrap productHeaders / gateway-route productAgent：同一个格式检查，任意产品名；
//   - bootstrap 错误上报：TokenWorks/(\S+)，取完整版本（已改用 productVersion；与旧写法逐项比对在 bootstrap 的 test/product-headers.test.mjs）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { PRODUCT_AGENT, numericVersion, productAgent, productVersion } from '../../edition/shared/product-agent.mjs'

const env = product => ({ TOKENWORKS_USER_AGENT_PRODUCT: product })

test('产品记号：格式对才用作 User-Agent，产品名不限', () => {
  assert.equal(productAgent(env('TokenWorks/0.2.205-test.20261130.780.38908')), 'TokenWorks/0.2.205-test.20261130.780.38908')
  assert.equal(productAgent(env('Other/1.0.0')), 'Other/1.0.0')
  for (const bad of ['TokenWorks/0.2.206 (evil)', 'TokenWorks/', '/0.2.206', 'bad value', '1TokenWorks/1.0', `TokenWorks/${'1'.repeat(41)}`, `${'A'.repeat(33)}/1.0`, 'TokenWorks/0.2.206\r\nX: y']) {
    assert.equal(productAgent(env(bad)), undefined, bad)
  }
  assert.equal(productAgent(env(`TokenWorks/${'1'.repeat(40)}`)), `TokenWorks/${'1'.repeat(40)}`)
  assert.equal(productAgent({}), undefined)
  // 旧底座的变量不读。
  assert.equal(productAgent({ EDUWORK_USER_AGENT_PRODUCT: 'EduWork/0.2.109' }), undefined)
  assert.equal(PRODUCT_AGENT.test('TokenWorks/0.3.2'), true)
})

test('完整版本：须是格式合格的 TokenWorks 记号，测试包后缀保留', () => {
  assert.equal(productVersion(env('TokenWorks/0.3.2')), '0.3.2')
  assert.equal(productVersion(env('TokenWorks/0.2.205-test.20261128.8')), '0.2.205-test.20261128.8')
  // failure-report 此前接受任意产品名（Other/1.0.0 → 1.0.0），现在和 remote 一样只认 TokenWorks。桌面壳只设 TokenWorks/<版本>。
  assert.equal(productVersion(env('Other/1.0.0')), undefined)
  // bootstrap 错误上报此前用 TokenWorks/(\S+)，带括号等字符的也收；现在格式不对就没有版本。
  assert.equal(productVersion(env('TokenWorks/0.3.2(x)')), undefined)
  assert.equal(productVersion(env('bad value')), undefined)
  assert.equal(productVersion({}), undefined)
  assert.equal(productVersion({ EDUWORK_USER_AGENT_PRODUCT: 'TokenWorks/0.2.106' }), undefined)
})

test('纯数字版本：取开头 1–4 段数字，后面只能跟 - 或 +', () => {
  assert.equal(numericVersion('0.2.205-test.20261128.8'), '0.2.205')
  assert.equal(numericVersion('0.2.207+build.4'), '0.2.207')
  assert.equal(numericVersion('1'), '1')
  assert.equal(numericVersion('1.2.3.4'), '1.2.3.4')
  for (const bad of ['latest', '1.2.3.4.5', '0.0.0dev', 'v1.2.3', '', undefined, null, 3]) assert.equal(numericVersion(bad), undefined, String(bad))
})

test('remote 的组合：版本部分此前用 .+，现在先过格式检查（只影响桌面壳不会给出的值）', () => {
  // 此前 TokenWorks/0.2.205-test_x 取 0.2.205；现在下划线不在允许的字符里，整条记号不算数。
  assert.equal(numericVersion(productVersion(env('TokenWorks/0.2.205-test_x'))), undefined)
  assert.equal(numericVersion(productVersion(env('TokenWorks/0.2.205-test.20261128.8'))), '0.2.205')
  assert.equal(numericVersion(productVersion(env('TokenWorks/latest'))), undefined)
})
