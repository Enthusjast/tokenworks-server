// Link the pinned official workspace for local plugin builds. No EduWork checkout.
import { readdirSync, readFileSync, mkdirSync, existsSync, realpathSync, symlinkSync } from 'node:fs'
import { resolve, join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const upstream = resolve(process.argv[2] ?? '../deepseek-harness')
const modules = join(root, 'node_modules')
function link(source, name) {
  const target = join(modules, name)
  if (existsSync(target)) {
    if (realpathSync(target) !== realpathSync(source)) throw Error(`Dependency already points elsewhere: ${name}`)
    return
  }
  mkdirSync(dirname(target), { recursive: true })
  symlinkSync(realpathSync(source), target, process.platform === 'win32' ? 'junction' : 'dir')
}
function packageAt(directory, name) {
  const manifest = join(directory, 'package.json')
  if (existsSync(manifest)) link(directory, name ?? JSON.parse(readFileSync(manifest, 'utf8')).name)
}
const hoisted = join(upstream, 'node_modules/.pnpm/node_modules')
for (const entry of readdirSync(hoisted)) {
  if (entry.startsWith('.')) continue
  if (entry.startsWith('@')) {
    for (const child of readdirSync(join(hoisted, entry))) packageAt(join(hoisted, entry, child), `${entry}/${child}`)
  } else packageAt(join(hoisted, entry), entry)
}
for (const entry of readdirSync(join(upstream, 'node_modules'))) {
  if (entry.startsWith('.')) continue
  const names = entry.startsWith('@')
    ? readdirSync(join(upstream, 'node_modules', entry)).map(child => `${entry}/${child}`) : [entry]
  for (const name of names) if (!existsSync(join(modules, name))) packageAt(join(upstream, 'node_modules', name), name)
}
for (const group of readdirSync(join(upstream, 'packages'), { withFileTypes: true })) {
  if (!group.isDirectory()) continue
  const directory = join(upstream, 'packages', group.name)
  for (const entry of readdirSync(directory, { withFileTypes: true })) if (entry.isDirectory()) packageAt(join(directory, entry.name))
}
for (const entry of readdirSync(join(upstream, 'vendor'), { withFileTypes: true })) if (entry.isDirectory()) packageAt(join(upstream, 'vendor', entry.name))
for (const entry of readdirSync(join(root, 'edition/plugins'), { withFileTypes: true })) if (entry.isDirectory()) packageAt(join(root, 'edition/plugins', entry.name))
packageAt(join(root, 'edition/plugins/dsh-knowledge-studio/packages/artifact-services'))
console.log('Official workspace and bundled campus plugin dependencies linked.')
