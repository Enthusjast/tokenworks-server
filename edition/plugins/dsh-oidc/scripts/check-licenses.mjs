import { readFileSync, existsSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../package.json', import.meta.url))
const manifest = JSON.parse(readFileSync(root, 'utf8'))
const allowed = new Set(['MIT', 'Apache-2.0', 'BSD-3-Clause', 'ISC', 'Python-2.0', '0BSD', 'BSD-2-Clause', '(MIT OR CC0-1.0)'])
// Preserve the upstream review's exact-version exceptions; new licenses fail closed.
const exceptions = new Map([
  ['fast-sha256@1.3.0', 'Unlicense'],
  ['@img/sharp-win32-x64@0.35.5', 'Apache-2.0 AND LGPL-3.0-or-later'],
  // The other platform copies of the same libvips build carry the same terms.
  ['@img/sharp-libvips-darwin-arm64@1.3.4', 'LGPL-3.0-or-later'],
  ['@img/sharp-libvips-darwin-x64@1.3.4', 'LGPL-3.0-or-later'],
  // Linux x64 is the same build (the AppImage already ships it); 12-15 the check first ran on Linux.
  ['@img/sharp-libvips-linux-x64@1.3.4', 'LGPL-3.0-or-later'],
  // LibreOffice Kit (DSH 0.3.0-rc.1): same MPL-2.0 terms as the reviewed 0.1.5; the kit 0.2.5
  // package ships one platform engine per platform, all at 0.2.4.
  ['@deepseek-ai/libreoffice-kit@0.2.5', 'MPL-2.0'],
  ['@deepseek-ai/libreoffice-kit-win32-x64@0.2.4', 'MPL-2.0'],
  ['@deepseek-ai/libreoffice-kit-win32-arm64@0.2.4', 'MPL-2.0'],
  ['@deepseek-ai/libreoffice-kit-darwin-arm64@0.2.4', 'MPL-2.0'],
  ['@deepseek-ai/libreoffice-kit-darwin-x64@0.2.4', 'MPL-2.0'],
  ['@deepseek-ai/libreoffice-kit-linux-x64-glibc@0.2.4', 'MPL-2.0'],
  ['@deepseek-ai/libreoffice-kit-linux-arm64-glibc@0.2.4', 'MPL-2.0'],
  // Their distributed LICENSE.md permits redistribution with this license text/link.
  ['lru-cache@11.5.1', 'BlueOak-1.0.0'],
  ['tar@7.5.22', 'BlueOak-1.0.0'],
  ['tar@8.1.8', 'BlueOak-1.0.0'],
  ['minipass@7.1.3', 'BlueOak-1.0.0'],
  ['chownr@3.0.0', 'BlueOak-1.0.0'],
  ['yallist@5.0.0', 'BlueOak-1.0.0'],
])
const visited = new Set()
const failures = []
const counts = new Map()
function visit(name, parent, optional = false) {
  const candidates = createRequire(parent).resolve.paths(name).map(directory => join(directory, name, 'package.json'))
  const found = candidates.find(file => existsSync(file))
  if (!found) {
    if (!optional) failures.push(`${name}: required dependency is missing`)
    return
  }
  const file = realpathSync(found)
  if (visited.has(file)) return
  visited.add(file)
  const metadata = JSON.parse(readFileSync(file, 'utf8'))
  const id = `${metadata.name}@${metadata.version}`
  if (typeof metadata.license !== 'string' || (!allowed.has(metadata.license) && exceptions.get(id) !== metadata.license)) failures.push(`${id}: unreviewed license ${metadata.license ?? '(missing)'}`)
  else counts.set(metadata.license, (counts.get(metadata.license) ?? 0) + 1)
  const optionalNames = new Set(Object.keys(metadata.optionalDependencies ?? {}))
  for (const dependency of Object.keys({ ...metadata.dependencies, ...metadata.optionalDependencies })) visit(dependency, file, optionalNames.has(dependency))
}
for (const name of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.devDependencies })) visit(name, root)
if (failures.length) throw Error(`Dependency license review required:\n${failures.join('\n')}`)
console.log(`Resolved dependency license allowlist passed for ${visited.size} packages: ${[...counts].map(([license, count]) => `${license}=${count}`).join(', ')}`)
