// Build the two halves of the plugin without the DSH source workspace.
//
// The client half must match the artifact contract DSH's own client builds emit:
// a CommonJS closure registered with `window.__ModuleLoader__`, whose external
// imports are answered by the loader's injected `require` (the module table).
// The registration id is this package's name, because that is how the loader
// matches a bundle to a Loader row; a renamed package with the old id never
// loads (mermaid 0.5.0 hit exactly that).
//
// The host half contributes nothing but has to exist: the client-module scan
// only serves `lib/client.js` for packages that are live Loader entries.
//
// Everything not requested through `dsh.client.inject` (or React) is bundled,
// which is why `Toast` from the shared primitives package stays a `require`
// while our own sources are inlined. Sourcemaps are emitted so audit reports
// and DevTools can cite `src/` lines.
import { build } from 'esbuild'
import { mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))
const manifest = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'))
if (typeof manifest.name !== 'string' || manifest.name === '') throw new Error('package.json needs a name')

// Every loader-provided module stays an import: the browser factory receives
// them from the module table. This is DSH's PLATFORM_MODULES roster
// (`packages/client/web/src/platform.ts` at 0.2.1-rc.5) plus whatever the
// package declares, and the set is a DSH-upgrade check point — a specifier
// missing here is either inlined (a duplicated runtime instance) or left as a
// require() the table cannot answer (a throw at boot).
const PLATFORM_MODULES = [
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis',
  'zod', '@tanstack/react-virtual',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
]
const external = [...new Set([...PLATFORM_MODULES, ...(manifest.dsh?.client?.inject ?? [])])]

await mkdir(new URL('./lib/', import.meta.url), { recursive: true })

await build({
  absWorkingDir: root,
  entryPoints: ['src/index.ts'],
  outfile: 'lib/index.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  packages: 'external',
})

await build({
  absWorkingDir: root,
  entryPoints: ['src/client/index.ts'],
  outfile: 'lib/client.js',
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  target: 'es2022',
  jsx: 'automatic',
  external,
  sourcemap: true,
  banner: {
    js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(manifest.name)}, factory: (require) => { var module = { exports: {} }; var exports = module.exports;`,
  },
  footer: { js: 'return module.exports; } });' },
})
