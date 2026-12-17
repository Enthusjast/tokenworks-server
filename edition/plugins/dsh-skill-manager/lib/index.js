import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { PersonalSkillStore } from './core.js'
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem'
import { fileURLToPath } from 'node:url'
import { readSkillCatalog } from './catalog.js'

export const name = 'skill-manager-native'
const remoteInitializers = []

export class SkillManagerService extends TypertRemoteService {
  static inject = ['profileContext', 'credentials']
  constructor(ctx) {
    super(ctx, 'skillManager')
    for (const initialize of remoteInitializers) initialize.call(this)
    this.store = new PersonalSkillStore(ctx.profileContext.home)
    this.lifetime = new AbortController()
    this.pending = new Set()
    this.catalogProvider = new FileSystemSkillProvider(ctx, { signal: this.lifetime.signal, invalidate() {} }, {
      providerName: 'skill-manager-catalog', includeDefaultRoots: false, watch: false,
      bundledSkillDir: fileURLToPath(new URL('./skills/', import.meta.resolve('@ustc/tokenworks-desktop/package.json')))
        .replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked'),
    })
    ctx.effect(() => async () => {
      this.lifetime.abort()
      await Promise.allSettled(this.pending)
      await this.catalogProvider.dispose()
    })
  }

  list() {
    return this.store.list()
  }

  catalog() {
    return this.track(signal => readSkillCatalog(this.ctx, this.catalogProvider, this.store, signal))
  }

  create(input) {
    return this.track(signal => this.store.create(input, signal))
  }

  importDirectory(sourcePath) {
    return this.track(signal => this.store.importDirectory(sourcePath, signal))
  }

  trashPersonalSkill(name) {
    return this.track(signal => this.store.remove(name, signal))
  }

  track(operation) {
    const request = this.ctx.invocation?.signal
    const signal = request ? AbortSignal.any([request, this.lifetime.signal]) : this.lifetime.signal
    const pending = operation(signal)
    this.pending.add(pending)
    const release = () => this.pending.delete(pending)
    pending.then(release, release)
    return pending
  }
}

for (const method of ['list', 'catalog', 'create', 'importDirectory', 'trashPersonalSkill']) {
  Remote(method)(SkillManagerService.prototype[method], {
    kind: 'method', name: method, static: false, private: false,
    addInitializer(initializer) { remoteInitializers.push(initializer) },
  })
}

export default SkillManagerService
