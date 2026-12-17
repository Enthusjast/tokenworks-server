import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
const initializers = []
export const name = 'tokenworks-models'
export default class TokenWorksModels extends TypertRemoteService {
  static inject = ['tokenworksBootstrap']
  constructor(ctx) {
    super(ctx, 'tokenworksModels')
    for (const initialize of initializers) initialize.call(this)
  }
  async list() {
    this.ctx.tokenworksBootstrap.nudge?.()
    void this.ctx.tokenworksBootstrap.personal?.nudge?.()
    return this.withStatus(this.ctx.tokenworksBootstrap.snapshot)
  }
  // 平台首页的「正常 / 拥塞」：只给快照里对上 id 的学校模型带上，取不到时为 null，界面不显示。
  async withStatus(read) {
    let statuses = {}
    // 每次列模型都会读，断网时会连续失败，所以记 debug 不记 warn；读不到就不显示状态。
    try { statuses = await this.ctx.tokenworksBootstrap.modelStatus?.read() ?? {} } catch (error) {
      this.ctx.logger?.debug?.(`tokenworks-models: 读不到模型状态：${error?.code ?? error?.name ?? 'error'}`)
    }
    const snapshot = read()
    // personal：是否在用个人模型（登录页「使用个人模型」），模型菜单据此换掉学校模型那一栏，免得界面再调一次远程接口。
    // 读不到个人模型状态时为 false，菜单按学校模式显示。切换个人模型走 tokenworks-bootstrap 的 tokenworksAccount。
    const personal = this.ctx.tokenworksBootstrap.personal?.active?.() === true
    return { ...snapshot, personal, models: snapshot.models.map(row => ({ ...row, status: Object.hasOwn(statuses, row.id) ? statuses[row.id] : null })) }
  }
  setContext(modelID, value) {
    let snapshot
    try { snapshot = this.ctx.tokenworksBootstrap.setContext(modelID, value) }
    catch (error) {
      if (error.name === 'ModelPreferenceError') throw new RemoteError('gateway/bad-request', error.message, {})
      throw new RemoteError('gateway/internal', '无法保存本机模型配置，请重试或检查数据目录权限 / Could not save model preferences; check data-directory permissions', {})
    }
    return this.withStatus(() => snapshot)
  }
}
for (const method of ['list', 'setContext']) Remote(method)(TokenWorksModels.prototype[method], {
  kind: 'method', name: method, static: false, private: false,
  addInitializer(initializer) { initializers.push(initializer) },
})
