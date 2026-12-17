// 从 bootstrap 读取登录配置，通过 tokenworksUsage 向客户端提供用量快照。
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { createUsageService } from './usage-service.js'
import { createQuotaResetService } from './quota-reset-service.js'

const initializers = []
export const name = 'tokenworks-usage'
export default class TokenworksUsage extends TypertRemoteService {
  static inject = ['tokenworksBootstrap']
  constructor(ctx) {
    super(ctx, 'tokenworksUsage')
    this.service = createUsageService({
      getBootstrap: () => this.ctx.tokenworksBootstrap,
      log: ctx.logger,
    })
    this.quotaReset = createQuotaResetService({
      getBootstrap: () => this.ctx.tokenworksBootstrap,
      // 重置后下次读取用量直接问服务端
      onReset: () => this.service.invalidate(),
      log: ctx.logger,
    })
    for (const initialize of initializers) initialize.call(this)
    // bootstrap 配置变化时使缓存失效。
    const bootstrap = ctx.tokenworksBootstrap
    ctx.effect(() => bootstrap.subscribe(() => {
      this.service.invalidate()
      this.quotaReset.invalidate()
    }), 'tokenworks-usage: bootstrap changes')
  }
  snapshot(request) { return this.service.snapshot(request) }
  resetStatus(request) { return this.quotaReset.status(request) }
  resetQuota(request) { return this.quotaReset.reset(request) }
}
for (const method of ['snapshot', 'resetStatus', 'resetQuota']) Remote(method)(TokenworksUsage.prototype[method], {
  kind: 'method', name: method, static: false, private: false,
  addInitializer(initializer) { initializers.push(initializer) },
})
