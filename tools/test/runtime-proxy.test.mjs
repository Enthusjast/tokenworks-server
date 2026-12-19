// 反向代理检查与非回环明文门禁（§10.3）。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer as createHttpsServer } from 'node:https'
import os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runProxyChecks } from '../../edition/runtime/cli/lib/commands/proxy.mjs'
import { cli, fence, freePort, handle, installation } from './fixtures/runtime-installation.mjs'

const externalAddress = () => Object.values(os.networkInterfaces()).flat().find(entry => entry?.family === 'IPv4' && !entry.internal)?.address

test('a non-loopback listener without TLS is refused unless the dev flag is given', async t => {
  const address = externalAddress()
  if (address === undefined) return t.skip('没有非回环 IPv4 地址')
  const fixture = installation()
  try {
    const port = await freePort()
    const refused = cli(fixture, ['start', '--port', String(port), '--host', address, '--json'])
    assert.equal(refused.status, 13)
    assert.equal(JSON.parse(refused.stdout).error.code, 'insecure-listener')
    // 拒绝发生在拉起 Host 之前：没有进程留下。
    assert.equal(cli(fixture, ['status']).status, 2)

    // 开发模式：明确接受风险才起得来；起得来的明文非回环地址，反代检查判它不通过。
    const dev = cli(fixture, ['start', '--port', String(port), '--host', address, '--allow-insecure-http', '--json'])
    assert.equal(dev.status, 0, dev.stderr)
    const checked = JSON.parse(cli(fixture, ['proxy-check', '--json']).stdout)
    assert.equal(checked.ok, false)
    assert.equal(checked.checks.find(check => check.id === 'public-url').ok, false)
    assert.equal(cli(fixture, ['stop']).status, 0)
  } finally { fixture.cleanup() }
})

test('proxy-check verifies Host, Origin, WebSocket, cookies, forwarded headers and the school callback', async () => {
  const fixture = installation()
  try {
    const port = await freePort()
    assert.equal(cli(fixture, ['start', '--port', String(port)]).status, 0)
    const good = JSON.parse(cli(fixture, ['proxy-check', '--json']).stdout)
    assert.equal(good.ok, true, JSON.stringify(good.checks))
    assert.deepEqual(good.checks.map(check => check.id), [
      'public-url', 'host-header', 'host-header-foreign', 'trusted-host', 'cookie', 'origin', 'websocket',
      'forwarded-headers', 'tls', 'oidc-redirect-uri',
    ])
    assert.ok(good.checks.every(check => check.ok && check.detail.length > 0))
    assert.equal(good.checks.find(check => check.id === 'host-header-foreign').detail, '被拒绝（403）')

    // 配了对外地址却连不上：只报这一项，其余无从谈起。
    assert.equal(cli(fixture, ['config', 'set', 'publicUrl', 'http://tokenworks.invalid']).status, 0)
    const unreachable = JSON.parse(cli(fixture, ['proxy-check', '--json']).stdout)
    assert.equal(unreachable.ok, false)
    assert.deepEqual(unreachable.checks.map(check => check.id), ['public-url'])

    assert.equal(cli(fixture, ['proxy-check', '--url', 'ftp://example.com']).status, 1)
    assert.equal(cli(fixture, ['stop']).status, 0)
    assert.equal(cli(fixture, ['proxy-check', '--json']).status, 2)
  } finally { fixture.cleanup() }
})

test('proxy-check reads the TLS certificate of an HTTPS address', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tokenworks-tls-'))
  const key = join(directory, 'key.pem')
  const cert = join(directory, 'cert.pem')
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert,
    '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { encoding: 'utf8' })
  if (made.status !== 0) { rmSync(directory, { recursive: true, force: true }); return t.skip('没有 openssl') }
  const server = createHttpsServer({ key: readFileSync(key), cert: readFileSync(cert) }, (request, response) => handle(request, response, 'normal'))
  server.on('upgrade', (request, socket) => {
    const close = status => { socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); socket.end() }
    if (fence(request) !== null) return close('403 Forbidden')
    if (!String(request.headers.cookie ?? '').includes('host-authentication-token')) return close('401 Unauthorized')
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    socket.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `https://127.0.0.1:${server.address().port}`
  try {
    const checks = await runProxyChecks({
      layout: {}, config: { publicUrl: null, trustedHosts: [] },
      state: { baseURL: `${origin}/`, launchURL: `${origin}/?token=t` },
      target: new URL(origin), ca: readFileSync(cert, 'utf8'), token: 't',
    })
    const byId = Object.fromEntries(checks.map(check => [check.id, check]))
    assert.equal(byId['public-url'].ok, true)
    assert.equal(byId.cookie.ok, true, byId.cookie.detail)
    assert.equal(byId.origin.ok, true, byId.origin.detail)
    assert.equal(byId.websocket.ok, true, byId.websocket.detail)
    assert.equal(byId.tls.ok, true, byId.tls.detail)
    assert.equal(byId.tls.level, 'ok')
    assert.match(byId.tls.detail, /127\.0\.0\.1/)
    // 没有在跑的实例，问不到 Host 的回调地址：这一项如实失败，其余不受影响。
    assert.equal(byId['oidc-redirect-uri'].ok, false)
  } finally {
    server.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
