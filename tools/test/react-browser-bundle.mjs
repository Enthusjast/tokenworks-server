// React 19 dropped the UMD builds these browser fixtures used to load, so bundle React and
// ReactDOM into one IIFE that defines the same globals (`window.React`, `window.ReactDOM`).
// The fixture serves the returned file as `/react.js`; pages must not load `/react-dom.js`.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'tsdown'

/**
 * Build the browser React bundle a fixture serves to its page.
 * @param folder - fixture directory that also receives the generated bundle.
 * @param runtime - product runtime whose `node_modules` carries react and react-dom.
 * @returns absolute path of the generated IIFE bundle.
 */
export async function buildReactBrowserBundle(folder, runtime) {
  await mkdir(folder, { recursive: true })
  const entry = join(folder, 'react-entry.mjs')
  await writeFile(entry, "import * as React from 'react'\nimport * as ReactDOM from 'react-dom/client'\nwindow.React = React\nwindow.ReactDOM = ReactDOM\n")
  await build({
    config: false,
    entry: { react: entry },
    outDir: folder,
    format: 'iife',
    platform: 'browser',
    dts: false,
    clean: false,
    define: { 'process.env.NODE_ENV': '"development"' },
    deps: { alwaysBundle: () => true },
    inputOptions: { resolve: { modules: [join(runtime, 'node_modules')] } },
  })
  return join(folder, 'react.iife.js')
}
