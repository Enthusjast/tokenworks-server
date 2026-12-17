// Retained from the school's reviewed literature transport patch.
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'

export interface ResolvedAddress {
  readonly address: string
  readonly family: 4 | 6
}

export type PublicTargetResult =
  | { readonly ok: true; readonly addresses: readonly ResolvedAddress[] }
  | { readonly ok: false; readonly error: string }

const BLOCKED_RANGES = (() => {
  const ranges = new BlockList()
  for (const [network, prefix] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ] as const) ranges.addSubnet(network, prefix, 'ipv4')
  for (const [network, prefix] of [
    ['::', 96],
    ['::ffff:0:0:0', 96],
    ['64:ff9b::', 96],
    ['64:ff9b:1::', 48],
    ['100::', 64],
    ['2001::', 32],
    ['2001:2::', 48],
    ['2001:db8::', 32],
    ['2002::', 16],
    ['fc00::', 7],
    ['fe80::', 10],
    ['fec0::', 10],
    ['ff00::', 8],
  ] as const) ranges.addSubnet(network, prefix, 'ipv6')
  return ranges
})()

function parseIpv6Groups(address: string): number[] | null {
  if (address.includes('%')) return null
  const lower = address.toLowerCase()
  const halves = lower.split('::')
  if (halves.length > 2) return null
  const parseSide = (side: string, allowIpv4Tail: boolean): number[] | null => {
    if (side === '') return []
    const parts = side.split(':')
    const out: number[] = []
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!
      if (allowIpv4Tail && i === parts.length - 1 && part.includes('.')) {
        if (isIP(part) !== 4) return null
        const octets = part.split('.').map(Number)
        out.push((octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!)
      } else {
        if (!/^[0-9a-f]{1,4}$/u.test(part)) return null
        out.push(Number.parseInt(part, 16))
      }
    }
    return out
  }
  if (halves.length === 1) {
    const groups = parseSide(halves[0]!, true)
    return groups !== null && groups.length === 8 ? groups : null
  }
  const left = parseSide(halves[0]!, false)
  const right = parseSide(halves[1]!, true)
  if (left === null || right === null) return null
  const missing = 8 - left.length - right.length
  if (missing < 1) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

function extractMappedIpv4(address: string): string | null {
  const groups = parseIpv6Groups(address)
  if (groups === null) return null
  if (groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff) {
    const g6 = groups[6]!
    const g7 = groups[7]!
    return `${g6 >> 8}.${g6 & 0xff}.${g7 >> 8}.${g7 & 0xff}`
  }
  return null
}

export function isBlockedAddress(address: string): boolean {
  if (typeof address !== 'string' || address.length === 0 || address.includes('%')) return true
  const family = isIP(address)
  if (family === 0) return true
  if (family === 6) {
    const mapped = extractMappedIpv4(address)
    if (mapped !== null) return BLOCKED_RANGES.check(mapped, 'ipv4')
    return BLOCKED_RANGES.check(address, 'ipv6')
  }
  return BLOCKED_RANGES.check(address, 'ipv4')
}

export async function resolvePublicTarget(
  href: string,
  resolve: (host: string, options: { all: true; verbatim: true }) => Promise<readonly { address: string; family?: number }[]> = lookup,
): Promise<PublicTargetResult> {
  const host = new URL(href).hostname.replace(/^\[|\]$/g, '')
  let rows: readonly { address: string; family?: number }[]
  const literalFamily = isIP(host)
  if (literalFamily === 4 || literalFamily === 6) {
    rows = [{ address: host, family: literalFamily }]
  } else {
    try {
      rows = await resolve(host, { all: true, verbatim: true })
    } catch {
      return { ok: false, error: `request failed: ${href}` }
    }
  }
  if (rows.length === 0 || rows.some(row => isBlockedAddress(row.address))) {
    return { ok: false, error: `private or local network address blocked: ${href}` }
  }
  const addresses: ResolvedAddress[] = []
  for (const row of rows) {
    const family = isIP(row.address)
    if (family !== 4 && family !== 6) {
      return { ok: false, error: `private or local network address blocked: ${href}` }
    }
    addresses.push({ address: row.address, family })
  }
  return { ok: true, addresses }
}

export async function privateTargetError(
  href: string,
  resolve: (host: string, options: { all: true; verbatim: true }) => Promise<readonly { address: string; family?: number }[]> = lookup,
): Promise<string | null> {
  const result = await resolvePublicTarget(href, resolve)
  return result.ok ? null : result.error
}
