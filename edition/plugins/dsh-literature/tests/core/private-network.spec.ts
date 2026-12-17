import { test } from 'vitest'
import assert from 'node:assert/strict'
import { isBlockedAddress, privateTargetError } from '../../src/core/private-network.ts'

test('literature refuses private and local network targets', async () => {
  for (const address of [
    '127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '::1', '::', '::7f00:1', '::127.0.0.1', '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:0001',
    '::ffff:0:7f00:1', '64:ff9b::127.0.0.1', '64:ff9b:1::1', '100::1', '2001::1', '2001:db8::1', '2002:7f00:0001::1',
    'fd00::1', 'fe80::1', 'fe80::1%eth0', 'fec0::1', 'not-an-ip',
  ]) assert.equal(isBlockedAddress(address), true, address)
  for (const address of ['202.38.64.1', '8.8.8.8', '2001:da8::1', '::ffff:8.8.8.8', '::ffff:0808:0808']) assert.equal(isBlockedAddress(address), false, address)
  const resolve = (table: Record<string, string[]>) => async (host: string) => (table[host] ?? []).map(address => ({ address }))
  assert.match(await privateTargetError('http://intranet.example/', resolve({ 'intranet.example': ['10.0.0.5'] })), /blocked/)
  assert.match(await privateTargetError('http://split.example/', resolve({ 'split.example': ['8.8.8.8', '192.168.0.1'] })), /blocked/)
  assert.equal(await privateTargetError('https://arxiv.example/', resolve({ 'arxiv.example': ['151.101.1.1'] })), null)
  assert.match(await privateTargetError('http://[::1]:8080/'), /blocked/)
  assert.match(await privateTargetError('http://127.0.0.1/'), /blocked/)
  assert.match(await privateTargetError('http://gone.example/', async () => { throw new Error('ENOTFOUND') }), /request failed/)
})
