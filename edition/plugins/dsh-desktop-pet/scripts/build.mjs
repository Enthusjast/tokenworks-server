import { build } from 'esbuild'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
await build({
  absWorkingDir: root, entryPoints: ['src/client.js'], outfile: 'lib/client.js',
  bundle: true, platform: 'browser', format: 'cjs', target: 'es2022', minify: true,
  external: ['react', 'react/*', '@deepseek-ai/dsh-client-ui-primitives'],
  define: { 'process.env.NODE_ENV': '"production"' },
  banner: { js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(manifest.name)}, factory: (require) => { var module = { exports: {} }; var exports = module.exports;` },
  footer: { js: 'return module.exports; } });' },
})
// Bundled Zod JIT templates contain whitespace-only lines; normalize the maintained artifact.
const output = new URL('../lib/client.js', import.meta.url)
await writeFile(output, (await readFile(output, 'utf8')).replace(/^[\t ]+$/gm, ''))
