// Apply bundled campus plugins to an explicitly isolated official Desktop profile.
import { mkdirSync, readFileSync, writeFileSync, existsSync, symlinkSync, realpathSync, lstatSync, unlinkSync } from 'node:fs'
import { resolve, join, dirname, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readDistribution } from './plugin-registry.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
if (!process.argv[2]) throw Error('Provide the isolated DSH_HOME directory')
const home = resolve(process.argv[2])
const built = resolve(process.argv[3] ?? join(root, '.local/campus'))
const profile = join(home, 'profiles/desktop')
// 随包插件清单（edition/distribution.json 的 plugins），与打包同一份；这里只用包名。
const entries = readDistribution(root).plugins
mkdirSync(profile, { recursive: true })
const manifestFile = join(profile, 'package.json')
const manifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, 'utf8')) : {
  name: 'tokenworks-desktop-dev', private: true, dependencies: {},
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
}
for (const entry of entries) {
  const source = join(built, 'node_modules', entry.name)
  const target = join(profile, 'node_modules', entry.name)
  mkdirSync(dirname(target), { recursive: true })
  if (!existsSync(target)) symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir')
  else if (realpathSync(target) !== realpathSync(source)) {
    if (!lstatSync(target).isSymbolicLink() || !realpathSync(target).startsWith(join(root, '.local') + sep)) {
      throw Error(`Refusing to replace a package outside this edition's build directory: ${entry.name}`)
    }
    unlinkSync(target)
    symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir')
  }
  manifest.dependencies[entry.name] = `file:${source.replaceAll('\\', '/')}`
}
manifest.dsh.profile.bundles = [...new Set([...manifest.dsh.profile.bundles, '@ustc/tokenworks-desktop'])]
writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n')
const patchFile = join(profile, 'cordis.patch.yml')
if (!existsSync(patchFile)) writeFileSync(patchFile, '[]\n')
console.log(`Campus development profile prepared: ${profile}`)
