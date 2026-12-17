import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { productInventory, inventoryIdentity } from './product-inventory.js'
import { capabilityReadiness } from './readiness.js'

const remoteInitializers = []
export class ComponentInventoryService extends TypertRemoteService {
  constructor(ctx) {
    super(ctx, 'productComponents')
    this.identity = inventoryIdentity.parse(JSON.parse(readFileSync(new URL('../inventory.json', import.meta.url), 'utf8')))
    this.coreRoot = dirname(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh/package.json')))
    this.artifactRoot = dirname(dirname(fileURLToPath(import.meta.resolve('@eduwork/dsh-artifact-services'))))
      .replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked')
    this.browserRoot = dirname(dirname(fileURLToPath(import.meta.resolve('@chatecnu-work/dsh-tool-browser'))))
    for (const initialize of remoteInitializers) initialize.call(this)
  }
  async list() {
    const readiness = await capabilityReadiness(process.env)
    return productInventory({ identity: this.identity, coreRoot: this.coreRoot, artifactRoot: this.artifactRoot, browserRoot: this.browserRoot,
      officePython: process.env.DSH_OFFICE_PYTHON, nodeVersion: process.versions.node, readiness })
  }
}
Remote('list')(ComponentInventoryService.prototype.list, {
  kind: 'method', name: 'list', static: false, private: false,
  addInitializer(initializer) { remoteInitializers.push(initializer) },
})
export default ComponentInventoryService
