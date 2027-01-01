import { statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { officeSitePackages } from './office-site-packages.js'
import { officialOfficeRuntime } from '@eduwork/dsh-artifact-services/official-office'
import { inspectMediaRuntime, findMediaBrowser, canPrepareBrowser, bundledBrowser } from '@eduwork/dsh-artifact-services/runtime'

/** Reuse the maintained, read-only runtime inspectors; never prepare a converter or a browser. */
export async function capabilityReadiness(environment) {
  const media = await inspectMediaRuntime({ environment })
  let office = null
  try {
    const runtime = officialOfficeRuntime(environment, { required: true })
    const kit = await import(pathToFileURL(runtime.entry).href)
    const discovered = await kit.discoverRuntime()
    const site = officeSitePackages(environment.DSH_OFFICE_PYTHON)
    // These are the six authoring libraries pinned in artifact-services/python/requirements.txt.
    for (const module of ['docx', 'openpyxl', 'pptx', 'pypdf', 'reportlab', 'PIL']) {
      if (!statSync(join(site, module, '__init__.py')).isFile()) throw Error('Missing office authoring library')
    }
    office = { version: discovered.version }
  } catch (error) {
    // This read-only page explicitly reports incomplete capability files, without logging local paths.
  }
  // 只报告来源，不把本机路径带到客户端。查询组件清单不能触发下载。
  const found = findMediaBrowser({ environment })
  const browserSource = found === bundledBrowser && found ? 'release-bundled'
    : found ? (found === findMediaBrowser({ environment, pinnedOnly: true }) ? 'managed-data' : 'system')
    : canPrepareBrowser() ? 'network-managed' : undefined
  return { mediaAvailable: media.available, office, browserSource }
}
