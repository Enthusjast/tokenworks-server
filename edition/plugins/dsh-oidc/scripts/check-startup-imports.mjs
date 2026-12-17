import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const loaded = []
const hooks = registerHooks({
  load(url, context, nextLoad) {
    loaded.push(url)
    return nextLoad(url, context)
  },
})
try {
  await import(process.env.DSH_OIDC_PACKAGE_ROOT
    ? pathToFileURL(resolve(process.env.DSH_OIDC_PACKAGE_ROOT, 'lib/provider/index.js'))
    : new URL('../lib/provider/index.js', import.meta.url))
} finally {
  hooks.deregister()
}
assert.equal(loaded.some(url => url.includes('/node_modules/typebox/')), false,
  'provider entry must not load TypeBox at startup')
