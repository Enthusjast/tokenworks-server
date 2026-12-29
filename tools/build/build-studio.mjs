// Build the maintained Studio workspace and retain only its runtime dependencies.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { createRequire } from 'node:module'

/**
 * Copy the Studio workspace into its build directory; tools/build/run-isolated-builds.mjs then runs its npm build there.
 * @returns {string} the build directory.
 */
export function stageStudio(source, output) {
  const buildRoot = join(output, '.build/studio')
  mkdirSync(buildRoot, { recursive: true })
  for (const child of readdirSync(source)) {
    if (['node_modules', 'dist', '.dev-local'].includes(child)) continue
    cpSync(join(source, child), join(buildRoot, child), { recursive: true,
      filter: path => !['node_modules', '__pycache__'].includes(basename(path)) })
  }
  return buildRoot
}

/**
 * Environment for the Studio build. A signed macOS release has already signed the bundled Node with the hardened
 * runtime, which refuses the freshly installed native modules of another team; the check then uses this build Node.
 * The packaged app signs those modules with its own identity.
 */
export function studioBuildEnvironment(python) {
  const env = { ...process.env, DSH_OFFICE_PYTHON: python }
  if (process.platform === 'darwin') delete env.DSH_OFFICE_NODE
  return env
}

// Only filter the shipped copy. Studio's build and type checks need the full dependency tree.
// Remotion transpiles user compositions without tsc. Keep executable TS, JS source maps
// (used by the renderer's error reports), licenses and native helpers.
function includeRuntimeFile(source) {
  // @rspack/core exposes ./module directly, even outside the "types" condition.
  if (/\.d\.[cm]?ts(?:\.map)?$/.test(source)) return source.replaceAll('\\', '/').endsWith('/@rspack/core/module.d.ts')
  return !source.endsWith('.test.ts') || !/\/node_modules\/zod\/src\/.*\/tests\//.test(source.replaceAll('\\', '/'))
}

export function copyStudioDependencies(buildRoot, owner, destination) {
  const lock = JSON.parse(readFileSync(join(buildRoot, 'package-lock.json'), 'utf8'))
  const libc = process.platform === 'linux' ? (process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl') : undefined
  const selected = new Set()
  function visit(directory) {
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
    const require = createRequire(join(directory, 'package.json'))
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies })) {
      // This workspace package is independently included by the campus bundle.
      if (name === '@eduwork/dsh-artifact-services') continue
      const dependency = require.resolve.paths(`${name}/package.json`).map(path => join(path, name)).find(path => existsSync(join(path, 'package.json')))
      if (!dependency) {
        const pinned = lock.packages[`node_modules/${name}`]
        if (manifest.optionalDependencies?.[name] && pinned?.optional
          && ((pinned.os && !pinned.os.includes(process.platform)) || (pinned.cpu && !pinned.cpu.includes(process.arch)) || (pinned.libc && !pinned.libc.includes(libc)))) continue
        throw Error(`Missing Studio runtime dependency: ${name}`)
      }
      const path = relative(buildRoot, dependency).replaceAll('\\', '/')
      const pinned = lock.packages[path]
      const installed = JSON.parse(readFileSync(join(dependency, 'package.json'), 'utf8'))
      if (!path.startsWith('node_modules/') || !pinned?.integrity || installed.version !== pinned.version) throw Error(`Unpinned Studio runtime dependency: ${name}`)
      if (name.startsWith('@deepseek-ai/')) throw Error(`Studio must use official host peers: ${name}`)
      if (selected.has(path)) continue
      selected.add(path)
      visit(dependency)
    }
  }
  visit(owner)
  for (const path of selected) {
    const target = join(destination, path)
    mkdirSync(target, { recursive: true })
    for (const child of readdirSync(join(buildRoot, path))) {
      if (child !== 'node_modules') cpSync(join(buildRoot, path, child), join(target, child), {
        recursive: true, filter: includeRuntimeFile,
      })
    }
  }
}
