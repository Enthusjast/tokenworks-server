// 词元工坊 Antigravity CLI (agy acp) 外部 Agent 插件。
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { applyPlugin } from './plugin.js'
import { METHODS } from './typert-schemas.js'

const initializers = []

export default class TokenworksAntigravity extends TypertRemoteService {
  static name = 'tokenworks-antigravity'
  static inject = ['tools', 'approval', 'subprocess', 'llm']
  constructor(ctx, config) {
    super(ctx, 'tokenworksAntigravity')
    this.actions = applyPlugin(ctx, config, {
      root: dshHomePath('plugins', 'tokenworks-antigravity'),
      Adapter: LlmAdapter,
    })
    for (const initialize of initializers) initialize.call(this)
  }
  async status() { return this.actions.state() }
  async signIn() { return this.actions.signIn() }
  async signInWithTerminal() { return this.actions.signInWithTerminal() }
  async agree() { return this.actions.agree() }
  async turnOff() { return this.actions.turnOff() }
  async refreshModels() { return this.actions.refreshModels() }
  async setModel(id, enabled, agreed) { return this.actions.setModel(id, enabled, agreed) }
  async quota() { return this.actions.quota() }
  async installCli() { return this.actions.install() }
}

for (const method of METHODS) {
  Remote(method)(TokenworksAntigravity.prototype[method], {
    kind: 'method', name: method, static: false, private: false,
    addInitializer(initializer) { initializers.push(initializer) },
  })
}
