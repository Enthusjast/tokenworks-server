import { readFile } from 'node:fs/promises'

const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'))
const allowed = new Set([
  'MIT', 'MIT-0', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD', '(MIT OR EUPL-1.1+)', 'Python-2.0', '(MIT OR CC0-1.0)',
])
// These are the official DSH test Host's separately installed native components,
// not code or binaries included in the mail npm archive.
const reviewedHostDependency = (path, entry) => entry.dev === true && (
  // DSH 0.3.0-rc.2: kit 0.2.5 with 0.2.4 platform packages, Linux glibc builds added.
  (/^node_modules\/@deepseek-ai\/libreoffice-kit(?:-(?:darwin-(?:arm64|x64)|win32-(?:arm64|x64)|linux-(?:arm64|x64)-glibc)|-wasm)?$/.test(path) && ['0.2.4', '0.2.5'].includes(entry.version) && entry.license === 'MPL-2.0') ||
  // node-tar and its isaacs helpers moved to the permissive Blue Oak licence; only the test Host pulls them in.
  (/^node_modules\/(?:tar|chownr|lru-cache|minipass|yallist)$/.test(path) && entry.license === 'BlueOak-1.0.0') ||
  (/^node_modules\/@img\/sharp-libvips-/.test(path) && entry.version === '1.3.4' && entry.license === 'LGPL-3.0-or-later') ||
  (/^node_modules\/@img\/sharp-(?:win32-|wasm32$)/.test(path) && entry.version === '0.35.5' && ['Apache-2.0 AND LGPL-3.0-or-later','Apache-2.0 AND LGPL-3.0-or-later AND MIT'].includes(entry.license)) ||
  (path === 'node_modules/fast-sha256' && entry.version === '1.3.0' && entry.license === 'Unlicense')
)
const counts = new Map()
const failures = []

for (const [path, metadata] of Object.entries(lock.packages ?? {})) {
  if (path === '') continue
  if (typeof metadata.license !== 'string' || metadata.license === '') failures.push(`${path}: missing license metadata`)
  else if (!allowed.has(metadata.license) && !reviewedHostDependency(path, metadata)) failures.push(`${path}: unreviewed license ${metadata.license}`)
  else counts.set(metadata.license, (counts.get(metadata.license) ?? 0) + 1)
}

if (failures.length > 0) throw new Error(`Dependency license review required:\n${failures.join('\n')}`)
console.log(`Lockfile license allowlist passed: ${[...counts].map(([license, count]) => `${license}=${count}`).join(', ')}`)
