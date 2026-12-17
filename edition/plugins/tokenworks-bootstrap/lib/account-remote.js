// 账号相关的远程服务 tokenworksAccount：本插件界面（lib/client.js）的错误上报开关、换账号提示、登录页「使用个人模型」，
// 以及 tokenworks-models 菜单里的「登录统一身份认证」都调这里。原先借 tokenworks-models 的远程服务转一手（审计 1215 第 3-5 节），
// 方法签名、错误码和文案照搬，数据格式见 account-schemas.js。
//
// 服务名不能用 tokenworksBootstrap：那是宿主服务（index.js 的 ctx.provide）的名字，这里注入它来读写状态。
// 单独一个文件、由 apply 动态加载：@deepseek-ai/dsh-typert-protocol 只在官方运行时里有，import index.js 的单测不受影响。
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { methods } from './account-schemas.js'

const initializers = []
export default class TokenWorksAccount extends TypertRemoteService {
  static inject = ['tokenworksBootstrap']
  constructor(ctx) {
    super(ctx, 'tokenworksAccount')
    for (const initialize of initializers) initialize.call(this)
  }
  // 错误上报开关（「设置 → 通用」）。available 为 false 时部署关闭了上报，界面不显示开关。
  async reportingStatus() {
    const reporting = this.ctx.tokenworksBootstrap.reporting
    return reporting ? { available: true, ...(await reporting.status()) } : { available: false, enabled: false }
  }
  async setReporting(enabled) {
    const reporting = this.ctx.tokenworksBootstrap.reporting
    if (!reporting) throw new RemoteError('gateway/bad-request', '错误上报未启用 / Error reporting is unavailable', {})
    try { return { available: true, ...(await reporting.setEnabled(enabled)) } }
    catch { throw new RemoteError('gateway/internal', '无法保存错误上报设置，请重试 / Could not save the error-report setting', {}) }
  }
  // 个人模型（登录页「使用个人模型」）：available 为 false 时部署只允许学校登录，登录页不显示入口。
  personalStatus() {
    return this.ctx.tokenworksBootstrap.personal?.status() ?? { available: false, active: false }
  }
  setPersonal(active) {
    const personal = this.ctx.tokenworksBootstrap.personal
    if (!personal?.status().available) throw new RemoteError('gateway/bad-request', '本机只允许登录学校使用 / Personal models are disabled on this device', {})
    try { return personal.set(active) }
    catch { throw new RemoteError('gateway/internal', '无法保存个人模型设置，请检查数据目录权限后重试 / Could not save the personal-model setting', {}) }
  }
  accountSwitchStatus() {
    return this.ctx.tokenworksBootstrap.accountSwitch?.status() ?? { switched: false }
  }
  dismissAccountSwitch() {
    try { return this.ctx.tokenworksBootstrap.accountSwitch?.dismiss() ?? { switched: false } }
    catch { throw new RemoteError('gateway/internal', '无法保存，请检查数据目录权限后重试 / Could not save', {}) }
  }
}
for (const method of methods) Remote(method)(TokenWorksAccount.prototype[method], {
  kind: 'method', name: method, static: false, private: false,
  addInitializer(initializer) { initializers.push(initializer) },
})
