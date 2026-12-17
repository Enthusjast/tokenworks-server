// Locked npm files that an edition plugin needs beside it (e.g. a browser
// bundle its Host serves). Only the listed files are taken from the tarball,
// after the registry integrity matches; nothing is installed or executed.
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { dirname, join, posix } from 'node:path'

const NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u
const VERSION = /^\d+\.\d+\.\d+$/u

/**
 * Validate one `vendorPackages` row of an edition plugin.
 * @param {unknown} row - distribution.json entry.
 * @returns {{ name: string, version: string, integrity: string, files: string[] }}
 */
export function vendorPackage(row) {
  if (!row || typeof row !== 'object') throw new Error('Invalid vendor package')
  const { name, version, integrity, files } = row
  if (typeof name !== 'string' || !NAME.test(name)) throw new Error('Invalid vendor package name')
  if (typeof version !== 'string' || !VERSION.test(version)) throw new Error(`${name}: vendor packages require an exact version`)
  if (typeof integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{86}==$/u.test(integrity)) throw new Error(`${name}: sha512 integrity is required`)
  if (!Array.isArray(files) || files.length === 0) throw new Error(`${name}: list the files to take`)
  for (const file of files) {
    if (typeof file !== 'string' || file !== posix.normalize(file) || file.startsWith('/') || file.startsWith('..') || file.includes('\\'))
      throw new Error(`${name}: invalid vendor file ${file}`)
  }
  return { name, version, integrity, files: [...new Set(files)] }
}

/**
 * Regular files of a gzip tarball, keyed by path without npm's `package/` root.
 * @param {Buffer} gzip - tarball bytes.
 * @returns {Map<string, Buffer>}
 */
export function tarballFiles(gzip) {
  const tar = gunzipSync(gzip), files = new Map()
  let offset = 0, longName
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    const text = (start, length) => header.subarray(start, start + length).toString('utf8').replace(/\0.*$/su, '')
    const size = Number.parseInt(text(124, 12).trim() || '0', 8)
    const type = text(156, 1) || '0'
    const prefix = text(345, 155)
    const body = tar.subarray(offset + 512, offset + 512 + size)
    let path = longName ?? (prefix ? `${prefix}/${text(0, 100)}` : text(0, 100))
    longName = undefined
    if (type === 'x') {
      // PAX extended header: only the path record matters here.
      const match = /(?:^|\n)\d+ path=([^\n]*)\n/u.exec(body.toString('utf8'))
      if (match) longName = match[1]
    } else if (type === '0' || type === '7') {
      files.set(path.replace(/^[^/]+\//u, ''), Buffer.from(body))
    }
    offset += 512 + Math.ceil(size / 512) * 512
  }
  return files
}

function registries() {
  const configured = (process.env.NPM_CONFIG_REGISTRY || process.env.npm_config_registry || '').replace(/\/+$/, '')
  return [...new Set([configured, 'https://registry.npmjs.org', 'https://registry.npmmirror.com'].filter(Boolean))]
}

/**
 * Fetch a locked npm tarball and write the listed files into `destination`.
 * @param {unknown} row - vendor package row.
 * @param {string} destination - target package folder (…/node_modules/<name>).
 * @param {{ fetchImpl?: typeof fetch }} [options]
 */
export async function installVendorPackage(row, destination, { fetchImpl = fetch } = {}) {
  const pkg = vendorPackage(row)
  const base = pkg.name.split('/').pop()
  // Some runners cannot reach npmjs; the integrity check below makes any mirror safe.
  // The body is read inside the loop: a connection dropped mid-download also falls back to the next registry.
  let bytes, failure
  for (const registry of registries()) {
    try {
      const response = await fetchImpl(`${registry}/${pkg.name}/-/${base}-${pkg.version}.tgz`)
      if (response.ok) { bytes = Buffer.from(await response.arrayBuffer()); break }
      failure = new Error(`${pkg.name}@${pkg.version}: download failed (${response.status})`)
    } catch (error) { failure = error }
  }
  if (!bytes) throw failure
  const actual = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
  if (actual !== pkg.integrity) throw new Error(`${pkg.name}@${pkg.version}: integrity mismatch`)
  const files = tarballFiles(bytes)
  const manifest = JSON.parse(files.get('package.json')?.toString('utf8') ?? '{}')
  if (manifest.name !== pkg.name || manifest.version !== pkg.version) throw new Error(`${pkg.name}@${pkg.version}: tarball identity differs`)
  for (const file of pkg.files) {
    const body = files.get(file)
    if (!body) throw new Error(`${pkg.name}@${pkg.version}: ${file} is missing`)
    const target = join(destination, ...file.split('/'))
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, body)
  }
}
