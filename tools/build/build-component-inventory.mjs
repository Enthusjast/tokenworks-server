import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { createRequire } from 'node:module'
import { inventoryIdentity } from '../../edition/plugins/dsh-component-inventory/lib/product-inventory.js'
import { desktopIdentity } from './desktop-identity.mjs'

/** Generate public About metadata from the selected packages and prepared official payload. */
export function writeComponentInventory(root, output, entries, officePython) {
  const json = path => JSON.parse(readFileSync(path, 'utf8'))
  const lock = json(join(root, 'desktop.lock.json'))
  const require = createRequire(join(root, 'node_modules/@deepseek-ai/dsh-desktop/package.json'))
  const runtime = json(join(dirname(officePython), process.platform === 'win32' ? '../../runtime.json' : '../../../runtime.json'))
  const builtin = [], community = []
  for (const entry of entries) {
    const source = join(root, entry.source), manifest = json(join(source, 'package.json'))
    const communityLock = join(source, 'LOCK.json')
    if (existsSync(communityLock)) {
      const metadata = json(communityLock)
      community.push({ name: manifest.name, version: manifest.version, repository: metadata.repository.replace(/\.git$/u, '') })
    } else if (manifest.name === '@ustc/dsh-mermaid') {
      community.push({ name: manifest.name, version: manifest.version, repository: manifest.repository.url.replace(/^git\+/u, '').replace(/\.git$/u, '') })
    } else builtin.push(manifest.name)
  }
  const artifact = join(output, 'node_modules/@eduwork/dsh-artifact-services')
  const identity = inventoryIdentity.parse({
    release: { productName: desktopIdentity().productName, platform: `${process.platform}-${process.arch}`, productVersion: process.env.DSH_DESKTOP_BUILD_VERSION ?? lock.productVersion,
      dshVersion: lock.version, dshCommit: lock.commit, nodeVersion: runtime.node, pnpmVersion: runtime.pnpm,
      packageFlavor: process.env.TOKENWORKS_RELEASE === '1' ? (process.env.TOKENWORKS_BUNDLE_BROWSER === '1' ? 'offline' : 'standard') : 'development', distributionMode: 'desktop-release', feedbackUrl: 'https://git.ustc.edu.cn/wangfeng/tokenworks/-/issues/new',
      plugins: { builtin, community } },
    versions: { electron: json(require.resolve('electron/package.json')).version, python: runtime.python,
      chromium: json(join(root, 'edition/desktop/media-browser.lock.json')).version,
      remotion: json(join(artifact, 'node_modules/remotion/package.json')).version,
      playwright: json(join(output, 'node_modules/@chatecnu-work/dsh-tool-browser/node_modules/playwright-core/package.json')).version },
  })
  writeFileSync(join(output, 'node_modules/@chatecnu-work/dsh-component-inventory-native/inventory.json'), JSON.stringify(identity, null, 2) + '\n')
}
