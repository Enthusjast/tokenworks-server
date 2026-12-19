// 口令封装（无头 Runtime §10.1）：封装与解封、错误口令、文件权限、来源选择。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, chmod, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassphraseSecretBox, RuntimeSecretBox, isPassphraseEnvelope, passphraseFromEnvironment } from '../lib/passphrase-secret-box.js'

const secret = () => Buffer.from('wrapping-key-32-bytes-of-noise')

async function directory(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'tw-passphrase-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('封装与解封：口令正确才能打开，密文带版本头', async () => {
  const box = new PassphraseSecretBox(() => 'correct horse battery')
  assert.deepEqual(await box.status(), { available: true, backend: 'passphrase' })
  const sealed = await box.encrypt(secret())
  assert.equal(isPassphraseEnvelope(sealed), true)
  assert.equal(sealed.includes(secret()), false)
  assert.deepEqual(await box.decrypt(sealed), secret())
  // 每次封装都用新的盐和 IV。
  assert.equal((await box.encrypt(secret())).equals(sealed), false)
})

test('口令不对、密文被改、不是口令封装的，都报 passphrase-invalid', async () => {
  const sealed = await new PassphraseSecretBox(() => 'correct horse battery').encrypt(secret())
  await assert.rejects(new PassphraseSecretBox(() => 'another passphrase').decrypt(sealed), { code: 'passphrase-invalid' })
  const tampered = Buffer.from(sealed); tampered[tampered.length - 1] ^= 0x01
  await assert.rejects(new PassphraseSecretBox(() => 'correct horse battery').decrypt(tampered), { code: 'passphrase-invalid' })
  await assert.rejects(new PassphraseSecretBox(() => 'correct horse battery').decrypt(Buffer.from('desktop-sealed')), { code: 'passphrase-invalid' })
  await assert.rejects(new PassphraseSecretBox(() => 'correct horse battery').decrypt(Buffer.from('TWPS1')), { code: 'passphrase-invalid' })
})

test('没有口令时按暂时不可用处理，不当成身份读不出来', async () => {
  const box = new PassphraseSecretBox(() => undefined)
  assert.deepEqual(await box.status(), { available: false, reason: 'passphrase-missing', backend: 'passphrase' })
  assert.equal(await box.available(), false)
  await assert.rejects(box.encrypt(secret()), { code: 'secret-store-unavailable' })
  await assert.rejects(box.decrypt(Buffer.from('TWPS1')), { code: 'secret-store-unavailable' })
  const broken = new PassphraseSecretBox(() => undefined, { unavailableReason: 'passphrase-file-permissions' })
  assert.deepEqual(await broken.status(), { available: false, reason: 'passphrase-file-permissions', backend: 'passphrase' })
})

test('口令来源：环境变量、0600 文件；权限不对或读不出来就报原因', async t => {
  const dir = await directory(t)
  assert.deepEqual(passphraseFromEnvironment({}), {})
  // 直接给的口令读走就从环境里删掉：不能留给 Host 之后拉起的子进程。
  const direct = { TOKENWORKS_REMOTE_PASSPHRASE: 'from-env' }
  assert.deepEqual(passphraseFromEnvironment(direct), { passphrase: 'from-env' })
  assert.equal('TOKENWORKS_REMOTE_PASSPHRASE' in direct, false)
  // 调用方缓存一次的结果，删掉环境变量之后密钥盒照常可用。
  const cached = passphraseFromEnvironment({ TOKENWORKS_REMOTE_PASSPHRASE: 'from-env' })
  const box = new PassphraseSecretBox(async () => cached.passphrase ?? passphraseFromEnvironment({}).passphrase)
  const sealed = await box.encrypt(secret())
  assert.deepEqual(await box.decrypt(sealed), secret())

  const file = path.join(dir, 'passphrase')
  await writeFile(file, 'from-file\n')
  await chmod(file, 0o600)
  // 文件来源不删环境变量：口令文件换了不必重启。
  const viaFile = { TOKENWORKS_REMOTE_PASSPHRASE_FILE: file }
  assert.deepEqual(passphraseFromEnvironment(viaFile), { passphrase: 'from-file' })
  assert.equal(viaFile.TOKENWORKS_REMOTE_PASSPHRASE_FILE, file)

  await chmod(file, 0o644)
  assert.deepEqual(passphraseFromEnvironment({ TOKENWORKS_REMOTE_PASSPHRASE_FILE: file }), { reason: 'passphrase-file-permissions' })

  await chmod(file, 0o600)
  await writeFile(file, '')
  assert.deepEqual(passphraseFromEnvironment({ TOKENWORKS_REMOTE_PASSPHRASE_FILE: file }), { reason: 'passphrase-missing' })
  assert.deepEqual(passphraseFromEnvironment({ TOKENWORKS_REMOTE_PASSPHRASE_FILE: path.join(dir, 'missing') }), { reason: 'passphrase-file-unreadable' })
})

test('Runtime 选择器：桌面服务优先，否则口令；按内容决定交给谁解', async () => {
  const desktop = {
    available: async () => false,
    status: async () => ({ available: false, reason: 'desktop-services-missing' }),
    encrypt: async () => { throw new Error('desktop encrypt must not run') },
    decrypt: async () => { throw new Error('desktop decrypt must not run') },
  }
  const passphrase = new PassphraseSecretBox(() => 'correct horse battery')
  const runtime = new RuntimeSecretBox(desktop, passphrase)
  assert.deepEqual(await runtime.status(), { available: true, backend: 'passphrase' })
  const sealed = await runtime.encrypt(secret())
  assert.equal(isPassphraseEnvelope(sealed), true)
  assert.deepEqual(await runtime.decrypt(sealed), secret())
  // 桌面封的密文只交给桌面解；桌面此刻不可用就报暂时不可用，不改用口令。
  await assert.rejects(runtime.decrypt(Buffer.from('desktop-sealed')), { code: 'secret-store-unavailable' })

  const live = { ...desktop, available: async () => true, status: async () => ({ available: true, backend: 'libsecret' }),
    encrypt: async () => Buffer.from('desktop-sealed'), decrypt: async bytes => Buffer.from(`opened:${bytes.toString()}`) }
  const withDesktop = new RuntimeSecretBox(live, passphrase)
  assert.deepEqual(await withDesktop.status(), { available: true, backend: 'libsecret' })
  assert.equal((await withDesktop.encrypt(secret())).toString(), 'desktop-sealed')
  assert.equal((await withDesktop.decrypt(Buffer.from('x'))).toString(), 'opened:x')
  // 口令封的旧密文照样交给口令解。
  assert.deepEqual(await withDesktop.decrypt(sealed), secret())
})
