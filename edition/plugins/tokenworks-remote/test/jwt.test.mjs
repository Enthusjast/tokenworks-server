// JWT 校验的反例（MOBILE-BRIDGE.md §9.1，负责人 2026-11-27 定的最少覆盖：alg:none、HS256 冒充、换曲线、过期、签发方不对、签名被篡改）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, sign } from 'node:crypto'
import { HOST_CREDENTIAL_TYP, Jwks, TICKET_TYP, verifyJwt } from '../lib/jwt.js'

const issuer = 'https://id.example.edu/ai/api/v1'
const audience = 'https://relay.example.edu/'
const now = Date.UTC(2026, 10, 27) // 固定时钟
const seconds = Math.floor(now / 1000)
const b64 = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url')

const p256 = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const other = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' })
const jwk = { ...p256.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig' }
let fetches = 0
const jwks = () => new Jwks(async () => { fetches += 1; return { keys: [jwk, { ...p384.publicKey.export({ format: 'jwk' }), kid: 'k384' }] } })

function es256(header, payload, key = p256.privateKey) {
  const input = `${b64(header)}.${b64(payload)}`
  return `${input}.${sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
}

const payload = (extra = {}) => ({ iss: issuer, aud: audience, sub: 'ustc:alice', iat: seconds - 10, exp: seconds + 300, role: 'device', ...extra })
const options = (extra = {}) => ({ jwks: jwks(), issuer, audience, typ: TICKET_TYP, now: () => now, ...extra })

test('a well-formed ES256 ticket from the issuer passes', async () => {
  const value = await verifyJwt(es256({ alg: 'ES256', kid: 'k1', typ: 'JWT' }, payload()), options())
  assert.equal(value.sub, 'ustc:alice')
})

test('host credentials need their own typ', async () => {
  const token = es256({ alg: 'ES256', kid: 'k1', typ: HOST_CREDENTIAL_TYP }, payload())
  assert.equal((await verifyJwt(token, options({ typ: HOST_CREDENTIAL_TYP }))).sub, 'ustc:alice')
  await assert.rejects(verifyJwt(token, options()), /type/)
  await assert.rejects(verifyJwt(es256({ alg: 'ES256', kid: 'k1', typ: 'JWT' }, payload()), options({ typ: HOST_CREDENTIAL_TYP })), /type/)
})

test('alg none is refused', async () => {
  const token = `${b64({ alg: 'none', kid: 'k1', typ: 'JWT' })}.${b64(payload())}.`
  await assert.rejects(verifyJwt(token, options()))
  const withSignature = `${b64({ alg: 'none', kid: 'k1', typ: 'JWT' })}.${b64(payload())}.${Buffer.alloc(64).toString('base64url')}`
  await assert.rejects(verifyJwt(withSignature, options()), /header/)
})

test('HS256 signed with the public key as the secret is refused', async () => {
  const header = { alg: 'HS256', kid: 'k1', typ: 'JWT' }
  const input = `${b64(header)}.${b64(payload())}`
  const secret = p256.publicKey.export({ format: 'pem', type: 'spki' })
  const token = `${input}.${createHmac('sha256', secret).update(input).digest('base64url')}`
  await assert.rejects(verifyJwt(token, options()), /header|signature/)
})

test('a different curve is refused, even when the JWKS lists that key', async () => {
  const input = `${b64({ alg: 'ES256', kid: 'k384', typ: 'JWT' })}.${b64(payload())}`
  const token = `${input}.${sign('sha384', Buffer.from(input), { key: p384.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
  await assert.rejects(verifyJwt(token, options()), /signature/)
  // ES384 写成 ES256 也不行：P-384 的签名长 96 字节。
  await assert.rejects(verifyJwt(es256({ alg: 'ES384', kid: 'k1', typ: 'JWT' }, payload()), options()), /header/)
})

test('expired, future and wrong-issuer or wrong-audience tokens are refused after the signature check', async () => {
  await assert.rejects(verifyJwt(es256({ alg: 'ES256', kid: 'k1', typ: 'JWT' }, payload({ exp: seconds - 1 })), options()), /expired/)
  await assert.rejects(verifyJwt(es256({ alg: 'ES256', kid: 'k1', typ: 'JWT' }, payload({ iat: seconds + 3600 })), options()), /future/)
  await assert.rejects(verifyJwt(es256({ alg: 'ES256', kid: 'k1', typ: 'JWT' }, payload({ iss: 'https://evil.example/' })), options()), /issuer/)
  await assert.rejects(verifyJwt(es256({ alg: 'ES256', kid: 'k1', typ: 'JWT' }, payload({ aud: 'https://relay.example.edu' })), options()), /audience/)
  await assert.rejects(verifyJwt(es256({ alg: 'ES256', kid: 'k1', typ: 'JWT' }, payload({ sub: '' })), options()), /subject/)
})

test('a tampered payload or signature is refused', async () => {
  const token = es256({ alg: 'ES256', kid: 'k1', typ: 'JWT' }, payload())
  const [header, , signature] = token.split('.')
  await assert.rejects(verifyJwt(`${header}.${b64(payload({ sub: 'ustc:mallory' }))}.${signature}`, options()), /signature/)
  const flipped = Buffer.from(signature, 'base64url')
  flipped[10] ^= 1
  await assert.rejects(verifyJwt(`${token.split('.').slice(0, 2).join('.')}.${flipped.toString('base64url')}`, options()), /signature/)
})

test('a key the issuer does not publish is refused, including keys carried in the token', async () => {
  await assert.rejects(verifyJwt(es256({ alg: 'ES256', kid: 'k1', typ: 'JWT' }, payload(), other.privateKey), options()), /signature/)
  await assert.rejects(verifyJwt(es256({ alg: 'ES256', kid: 'unknown', typ: 'JWT' }, payload()), options()), /signature/)
  const embedded = { alg: 'ES256', kid: 'k1', typ: 'JWT', jwk: other.publicKey.export({ format: 'jwk' }) }
  await assert.rejects(verifyJwt(es256(embedded, payload(), other.privateKey), options()), /header/)
  await assert.rejects(verifyJwt(es256({ alg: 'ES256', kid: 'k1', typ: 'JWT', crit: ['exp'] }, payload()), options()), /header/)
})

test('an unknown kid refetches the JWKS once, not on every token', async () => {
  const keys = jwks()
  fetches = 0
  await verifyJwt(es256({ alg: 'ES256', kid: 'k1', typ: 'JWT' }, payload()), options({ jwks: keys }))
  await verifyJwt(es256({ alg: 'ES256', kid: 'k1', typ: 'JWT' }, payload()), options({ jwks: keys }))
  assert.equal(fetches, 1)
  await assert.rejects(verifyJwt(es256({ alg: 'ES256', kid: 'gone', typ: 'JWT' }, payload()), options({ jwks: keys })))
  assert.equal(fetches, 2)
})

test('malformed input never throws anything but a rejection', async () => {
  for (const token of [undefined, '', 'a.b', 'a.b.c', `${b64('x')}.${b64('y')}.${b64('z')}`, 'x'.repeat(9000)]) {
    await assert.rejects(verifyJwt(token, options()))
  }
  await assert.rejects(verifyJwt(es256({ alg: 'ES256', kid: 'k1', typ: 'JWT' }, payload()), { ...options(), typ: undefined }), /type/)
})
