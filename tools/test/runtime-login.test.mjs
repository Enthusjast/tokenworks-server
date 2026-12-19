// 粘贴登录（§10.2）：--callback-url、有效期、粘错地址时这次登录还在、错误说人话。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cli, freePort, installation } from './fixtures/runtime-installation.mjs'

async function started() {
  const fixture = installation()
  const port = await freePort()
  const result = cli(fixture, ['start', '--port', String(port)])
  assert.equal(result.status, 0, result.stderr)
  return { fixture, origin: new URL(cli(fixture, ['url']).stdout.trim()).origin }
}
const good = origin => `${origin}/oauth/callback?code=abc&state=st-1`

test('login takes a pasted callback URL, never echoes it, and says how long the attempt is valid', async () => {
  const { fixture, origin } = await started()
  try {
    const result = cli(fixture, ['login', '--callback-url', good(origin)])
    assert.equal(result.status, 0, result.stderr)
    // 授权链接给人和浏览器看，可以进标准输出；回调地址本身不打印。
    assert.match(result.stdout, /https:\/\/id\.ustc\.edu\.cn\/authorize\?state=st-1/)
    assert.match(result.stdout, /有效期到 .*（约 10 分钟后）；/)
    assert.equal(result.stdout.trimEnd().split('\n').at(-1), '已登录：张三')
    assert.match(result.stderr, /会留在 shell 历史/)
    assert.ok(!result.stdout.includes('code=abc') && !result.stderr.includes('code=abc'))
  } finally { fixture.cleanup() }
})

test('login reads the callback URL from stdin, and --json keeps stdout to the document', async () => {
  const { fixture, origin } = await started()
  try {
    const piped = cli(fixture, ['login', '--callback-url', '-', '--json'], { input: `${good(origin)}\n` })
    assert.equal(piped.status, 0, piped.stderr)
    assert.deepEqual(JSON.parse(piped.stdout), { ok: true, account: { state: 'connected', profileId: 'ustc', userName: '张三', credentialReady: true } })
    assert.match(piped.stderr, /id\.ustc\.edu\.cn\/authorize/)
    assert.ok(!piped.stdout.includes('code=abc'))
  } finally { fixture.cleanup() }
})

test('a wrong pasted URL keeps the login alive for the next paste; a URL given on the command line fails with the reason', async () => {
  const { fixture, origin } = await started()
  try {
    const retried = cli(fixture, ['login'], {
      input: `https://evil.example/oauth/callback?code=x&state=st-1\n${origin}/wrong?state=st-1\n${good(origin)}\n`,
    })
    assert.equal(retried.status, 0, retried.stderr)
    assert.equal(retried.stdout.trimEnd().split('\n').at(-1), '已登录：张三')
    assert.match(retried.stdout, /这个地址不能用：粘的不是这次登录的回调地址/)
    assert.match(retried.stdout, /这个地址不能用：粘的地址不是回调地址/)

    const failed = cli(fixture, ['login', '--callback-url', 'https://evil.example/oauth/callback?state=st-1', '--json'])
    assert.equal(failed.status, 1)
    const error = JSON.parse(failed.stdout).error
    assert.equal(error.code, 'login-failed')
    assert.equal(error.details.code, 'oidc_callback_origin_mismatch')

    const denied = cli(fixture, ['login', '--callback-url', `${origin}/oauth/callback?error=access_denied&state=st-1`])
    assert.equal(denied.status, 1)
    assert.match(denied.stderr, /学校认证被拒绝或取消/)
  } finally { fixture.cleanup() }
})

test('login without any input refuses to ask', async () => {
  const { fixture } = await started()
  try {
    assert.equal(cli(fixture, ['login', '--no-input']).status, 14)
  } finally { fixture.cleanup() }
})
