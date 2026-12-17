// Unit transports stub fetch; DNS is external input too. Live tests use their separate config.
import { beforeEach, vi } from 'vitest'
import { lookup } from 'node:dns/promises'
import { setHttpTransportForTests } from '../src/core/http.ts'
vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }))
beforeEach(() => { vi.mocked(lookup).mockResolvedValue([{ address: '203.0.113.10', family: 4 }]) })
// Production never uses globalThis.fetch (audit S-2); the unit tests stub it, so route the transport there explicitly.
setHttpTransportForTests((url, init) => globalThis.fetch(url, init))
