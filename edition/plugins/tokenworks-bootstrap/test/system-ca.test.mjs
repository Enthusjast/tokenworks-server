// 议题 67：系统里缓存了中间证书、没有它的上级时，不能让它挡住网站自己发来的证书链。
// 证书现场生成，用真实的 TLS 握手核对。
import test from 'node:test'
import assert from 'node:assert/strict'
import tls from 'node:tls'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { repairSystemCertificates, withoutDanglingIntermediates } from '../lib/system-ca.js'

const HAS_OPENSSL = spawnSync('openssl', ['version']).status === 0

/** 与 id.ustc.edu.cn 相同的结构：网站 ← 签发证书 ← 上级 ← 根；网站发来前三张。 */
function chain(t) {
  const dir = mkdtempSync(join(tmpdir(), 'system-ca-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const run = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' })
  const issue = (name, issuer, ext) => {
    writeFileSync(join(dir, `${name}.ext`), ext)
    run('req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', `/CN=${name}`)
    run('x509', '-req', '-in', `${name}.csr`, '-days', '2', '-out', `${name}.pem`, '-extfile', `${name}.ext`, ...(issuer ? ['-CA', `${issuer}.pem`, '-CAkey', `${issuer}.key`, '-CAcreateserial'] : ['-signkey', `${name}.key`]))
    return readFileSync(join(dir, `${name}.pem`), 'utf8')
  }
  const ca = 'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\n'
  const root = issue('root', undefined, ca), upper = issue('upper', 'root', ca), issuing = issue('issuing', 'upper', ca)
  const site = issue('localhost', 'issuing', 'subjectAltName=DNS:localhost\n')
  return { root, upper, issuing, site, key: readFileSync(join(dir, 'localhost.key'), 'utf8') }
}

test('a cached intermediate without its issuer no longer breaks the connection', { skip: !HAS_OPENSSL }, async t => {
  const { root, upper, issuing, site, key } = chain(t)
  const server = tls.createServer({ key, cert: site + issuing + upper }, socket => socket.end())
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const connect = ca => new Promise(resolve => {
    const socket = tls.connect({ port: server.address().port, host: '127.0.0.1', servername: 'localhost', ca }, () => { socket.destroy(); resolve('ok') })
    socket.on('error', error => resolve(error.code))
  })
  assert.equal(await connect([root]), 'ok')
  assert.equal(await connect([root, issuing]), 'UNABLE_TO_GET_ISSUER_CERT') // 用户报告的错误
  assert.deepEqual(withoutDanglingIntermediates([root, issuing]), [root])
  assert.equal(await connect(withoutDanglingIntermediates([root, issuing])), 'ok')
  // 上级都在时保留，单位内网可能靠它们才连得上；顺序不影响结果
  assert.deepEqual(withoutDanglingIntermediates([issuing, upper, root]), [issuing, upper, root])
  assert.equal(await connect([issuing, upper, root]), 'ok')
  assert.deepEqual(withoutDanglingIntermediates(['not a certificate', issuing]), ['not a certificate'])

  // 装到整个进程
  const calls = [], warned = []
  const api = { getCACertificates: kind => { assert.equal(kind, 'default'); return [root, issuing] }, setDefaultCACertificates: list => calls.push(list) }
  assert.equal(repairSystemCertificates({ env: { NODE_USE_SYSTEM_CA: '1' }, api }), 1)
  assert.deepEqual(calls, [[root]])
  for (const env of [{}, { NODE_USE_SYSTEM_CA: '0' }]) assert.equal(repairSystemCertificates({ env, api }), 0) // 用户自己关掉的
  assert.equal(repairSystemCertificates({ env: { NODE_USE_SYSTEM_CA: '1' }, api: { ...api, getCACertificates: () => [root] } }), 0)
  assert.equal(repairSystemCertificates({ env: { NODE_USE_SYSTEM_CA: '1' }, api: { ...api, getCACertificates: () => { throw new Error('denied') } }, log: { warn: text => warned.push(text) } }), 0)
  assert.equal(calls.length, 1)
  assert.match(warned[0], /denied/)
})

test('Node\'s own root list is left alone', () => {
  assert.equal(withoutDanglingIntermediates([...tls.rootCertificates]).length, tls.rootCertificates.length)
})
