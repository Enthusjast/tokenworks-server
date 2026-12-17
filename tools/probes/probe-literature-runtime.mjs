// Synthetic retrieval and Agent; actual staged package and official runtime peers.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { mkdtemp, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { probeLiterature } from '../../edition/plugins/dsh-literature/scripts/probe-runtime.mjs'
import { loadNativeToolRoot, mountSessionLayer } from './probe-host-compat.mjs'

if (!process.argv[2]) throw Error('Provide the built campus directory')
const require = createRequire(resolve(process.argv[2], 'node_modules/@eduwork/dsh-literature/package.json'))
const load = name => import(pathToFileURL(require.resolve(name)).href)
const output = await mkdtemp(join(tmpdir(), 'tokenworks-literature-'))
try {
  console.log(JSON.stringify(await probeLiterature({ load, output, executor: await loadNativeToolRoot(load), prepare: ctx => mountSessionLayer(ctx, load) }), null, 2))
} finally {
  await rm(output, { recursive: true, force: true })
}
