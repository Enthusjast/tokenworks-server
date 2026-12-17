// 失败排查：一轮运行因模型平台错误失败时，用户确认后把这一轮提交给学校（ai-bootstrap /failure）。
// 会话从 ctx.sessions 按 ID 取，提交经 bootstrap 的 submitFailure()（带登录令牌）。
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { createFailureService } from './failure-service.js'
import { userPluginList } from './plugin-list.js'

const initializers = []
export const name = 'tokenworks-failure-report'
export default class TokenworksFailureReport extends TypertRemoteService {
  static inject = ['tokenworksBootstrap', 'sessions']
  constructor(ctx) {
    super(ctx, 'tokenworksFailure')
    this.service = createFailureService({
      getSession: id => this.ctx.sessions.get(id),
      getBootstrap: () => this.ctx.tokenworksBootstrap,
      getPlugins: () => userPluginList(this.ctx.get('profileContext')?.dir, this.ctx.get('profileContext')?.installAnchor),
      log: ctx.logger,
    })
    for (const initialize of initializers) initialize.call(this)
    ctx.on('oidc/accounts-changed', () => { this.service.clear() })
    ctx.on('tokenworks/account-switched', () => { this.service.clear() })
  }
  preview(request) { return this.service.preview(request) }
  submit(request) { return this.service.submit(request) }
  reportable(request) { return this.service.reportable(request) }
}
for (const method of ['preview', 'submit', 'reportable']) Remote(method)(TokenworksFailureReport.prototype[method], {
  kind: 'method', name: method, static: false, private: false,
  addInitializer(initializer) { initializers.push(initializer) },
})
