import { test } from 'node:test'
import assert from 'node:assert/strict'
import { productHeaders } from '../lib/index.js'

test('productHeaders 不读旧底座的 EDUWORK_USER_AGENT_PRODUCT，版本只有桌面壳设的一个来源', () => {
  assert.deepEqual(productHeaders({ EDUWORK_USER_AGENT_PRODUCT: 'TokenWorks/0.2.106' }), {})
  assert.deepEqual(productHeaders({ EDUWORK_USER_AGENT_PRODUCT: 'TokenWorks/0.3.3', TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks/0.3.3-test.20261215.1' }),
    { 'user-agent': 'TokenWorks/0.3.3-test.20261215.1' })
})

test('新底座的变量同样带上版本，否则服务端版本门禁会把新版当成旧版', () => {
  assert.deepEqual(productHeaders({ TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks/0.2.201' }), { 'user-agent': 'TokenWorks/0.2.201' })
})

test('productHeaders 缺失或格式不对时不带', () => {
  assert.deepEqual(productHeaders({}), {})
  assert.deepEqual(productHeaders({ TOKENWORKS_USER_AGENT_PRODUCT: 'TokenWorks 0.2.106\r\nx: y' }), {})
})

// 解析改用 edition/shared/product-agent.mjs（审计 1215 R4 收尾）之前的写法，原样冻结在这里：
// 发给服务端的请求头（bootstrap 请求的 user-agent、模型请求 UA 前缀）取值和格式必须逐字不变。
const OLD_PRODUCT_AGENT = /^[A-Za-z][A-Za-z0-9.-]{0,31}\/[0-9A-Za-z.+-]{1,40}$/
const oldProductHeaders = env => {
  const product = env.TOKENWORKS_USER_AGENT_PRODUCT
  return typeof product === 'string' && OLD_PRODUCT_AGENT.test(product) ? { 'user-agent': product } : {}
}
const oldProductAgent = env => {
  const product = env.TOKENWORKS_USER_AGENT_PRODUCT
  return typeof product === 'string' && OLD_PRODUCT_AGENT.test(product) ? product : undefined
}
// 错误上报的版本：旧写法 TokenWorks/(\S+)，再经 ErrorReporter 的 version()（[0-9A-Za-z.+-]{1,64}）过滤。
const REPORT_VERSION = /^[0-9A-Za-z.+-]{1,64}$/
const reported = value => typeof value === 'string' && REPORT_VERSION.test(value) ? value : undefined
const oldReportVersion = env => reported(/^TokenWorks\/(\S+)$/.exec(env.TOKENWORKS_USER_AGENT_PRODUCT ?? '')?.[1])

function corpus() {
  const fixed = [undefined, '', 'TokenWorks/0.3.2', 'TokenWorks/0.3.3-test.20261215.1', 'TokenWorks/0.2.205-test.20261130.780.38908',
    'TokenWorks/0.2.208+build.4', 'Other/1.0.0', 'tokenworks/0.3.2', 'TokenWorks/', '/0.3.2', 'TokenWorks 0.3.2', 'TokenWorks/0.3.2 ',
    ' TokenWorks/0.3.2', 'TokenWorks/0.3.2\r\nx: y', 'TokenWorks/0.3.2\n', 'TokenWorks/0.3.2(x)', 'TokenWorks/0.3.2/1', 'TokenWorks//0.3.2',
    'TokenWorks/0_3_2', 'TokenWorks/版本', '1TokenWorks/1.0', `TokenWorks/${'1'.repeat(40)}`, `TokenWorks/${'1'.repeat(41)}`,
    `${'A'.repeat(32)}/1.0`, `${'A'.repeat(33)}/1.0`, 'A/1', 'A.b-c/1+2']
  // 固定种子的伪随机串，前缀偏向 TokenWorks/，字符集含格式边界上的字符。
  let seed = 0x5eed
  const next = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32
  // 一半只用版本允许的字符（多数合格，长度跨过 40 的边界），一半混进格式外的字符。
  const valid = '0123456789.+-aZ', mixed = 'TokenWorks0123456789.+-_/ ()\r\n\t:;,"\'中aZ'
  const random = Array.from({ length: 20000 }, () => {
    const prefix = ['', 'TokenWorks/', 'TokenWorks/', 'TokenWorks', 'Other/', 'T/'][Math.floor(next() * 6)]
    const alphabet = next() < 0.5 ? valid : mixed
    return prefix + Array.from({ length: Math.floor(next() * 50) }, () => alphabet[Math.floor(next() * alphabet.length)]).join('')
  })
  return [...fixed, ...random].map(value => (value === undefined ? {} : { TOKENWORKS_USER_AGENT_PRODUCT: value }))
}

test('改用共享解析后，bootstrap 请求头与模型请求 UA 前缀和以前逐字相同', async () => {
  const { productAgent } = await import('../lib/gateway-route.js')
  let accepted = 0
  for (const env of corpus()) {
    assert.deepEqual(productHeaders(env), oldProductHeaders(env), JSON.stringify(env))
    assert.equal(productAgent(env), oldProductAgent(env), JSON.stringify(env))
    if (oldProductAgent(env) !== undefined) accepted++
  }
  assert.ok(accepted > 3000, `语料里合格的记号太少（${accepted}），比对没有意义`)
})

test('错误上报的版本：只有 41–64 字符的版本此前收、现在不收（转去读 desktop-start.json），其余相同', async () => {
  const { productVersion } = await import('../lib/product-agent.mjs')
  for (const env of corpus()) {
    const before = oldReportVersion(env), after = reported(productVersion(env))
    if (before !== undefined && before.length > 40) assert.equal(after, undefined)
    else assert.equal(after, before, JSON.stringify(env))
  }
})
