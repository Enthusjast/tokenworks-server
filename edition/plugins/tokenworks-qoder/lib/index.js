// 词元工坊的 Qoder 插件（BETA），见 README.md。
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { applyPlugin } from './plugin.js'
import { METHODS } from './typert-schemas.js'

const initializers = []

export default class TokenworksQoder extends TypertRemoteService {
  static name = 'tokenworks-qoder'
  static inject = ['tools', 'approval', 'subprocess']
  constructor(ctx, config) {
    super(ctx, 'tokenworksQoder')
    this.actions = applyPlugin(ctx, config, { root: dshHomePath('plugins', 'tokenworks-qoder'), Adapter: LlmAdapter })
    for (const initialize of initializers) initialize.call(this)
  }
  async status() { return this.actions.status() }
  async signIn() { return this.actions.signIn() }
  async signInWithTerminal() { return this.actions.signInWithTerminal() }
  async turnOff() { return this.actions.turnOff() }
  async installCli() { return this.actions.installCli() }
  async cancelInstall() { return this.actions.cancelInstall() }
  async removeCli() { return this.actions.removeCli() }
  async refreshModels() { return this.actions.refreshModels() }
  async setModel(id, enabled, agreed) { return this.actions.setModel(id, enabled, agreed) }
  async setContext(id, size) { return this.actions.setContext(id, size) }
  async quota(fresh) { return this.actions.quota(fresh) }
  async sessionUsage(sessionId) { return this.actions.sessionUsage(sessionId) }
}
for (const method of METHODS) {
  Remote(method)(TokenworksQoder.prototype[method], {
    kind: 'method', name: method, static: false, private: false,
    addInitializer(initializer) { initializers.push(initializer) },
  })
}
