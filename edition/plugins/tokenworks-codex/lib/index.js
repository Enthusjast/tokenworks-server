// 词元工坊 Codex ACP 外部 Agent 插件。
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { apply, applyPlugin, launch } from './host.js'
import { METHODS } from './typert-schemas.js'

export { apply, applyPlugin, launch }
export const name = 'tokenworks-codex'
export const inject = ['tools', 'approval', 'subprocess', 'llm']

const initializers = []

export default class TokenworksCodex extends TypertRemoteService {
  static name = 'tokenworks-codex'
  static inject = ['tools', 'approval', 'subprocess', 'llm']
  constructor(ctx, config) {
    super(ctx, 'tokenworksCodex')
    this.actions = applyPlugin(ctx, config, {
      root: dshHomePath('plugins', 'tokenworks-codex'),
      Adapter: LlmAdapter,
    })
    for (const initialize of initializers) initialize.call(this)
  }
  async status() { return this.actions.state() }
  async signIn() { return this.actions.signIn() }
  async signInWithTerminal() { return this.actions.signInWithTerminal() }
  async turnOff() { return this.actions.turnOff() }
  async refreshModels() { return this.actions.refreshModels() }
  async setModel(id, enabled, agreed) { return this.actions.setModel(id, enabled, agreed) }
  async quota() { return this.actions.quota() }
  async installCli() { return this.actions.install() }
}

for (const method of METHODS) {
  Remote(method)(TokenworksCodex.prototype[method], {
    kind: 'method', name: method, static: false, private: false,
    addInitializer(initializer) { initializers.push(initializer) },
  })
}
