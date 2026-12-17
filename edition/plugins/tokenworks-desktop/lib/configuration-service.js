import {Remote,TypertRemoteService} from '@deepseek-ai/dsh-typert-protocol'

const initializers=[]
/** Owner-only RPC. Deployment data stays in the Host startup owner. */
export default class ConfigurationService extends TypertRemoteService {
  static inject=['desktopServices']
  constructor(ctx,startup) {
    super(ctx,'tokenworksUpdates')
    for (const initialize of initializers) initialize.call(this)
    this.startup=startup
  }
  status() { return this.startup.status() }
  check(retryFailed) { return this.startup.check(retryFailed) }
  download() { return this.startup.download() }
  importOffline(retryFailed) { return this.startup.importOffline(signal=>this.ctx.desktopServices.pickConfiguration(signal),retryFailed) }
  /**
   * 无头 Runtime 没有原生文件选择框：路径由命令给出，校验仍走启动事务的 importOffline
   * （签名、版本回退、文件类型都照旧；docs/planning/TOKENWORKS-RUNTIME.md §9）。
   */
  importPath(path,retryFailed) {
    if (typeof path!=='string'||path.length===0||path.length>4096||!path.startsWith('/')) {
      throw Object.assign(new Error('configuration import path must be an absolute file path'),{code:'invalid-path'})
    }
    return this.startup.importOffline(async()=>path,retryFailed)
  }
  selectPolicy(policy) { return this.startup.selectPolicy(policy) }
  confirmStartup() { return this.startup.confirmStartup() }
}
for (const method of ['status','check','download','importOffline','importPath','selectPolicy','confirmStartup']) {
  Remote(method)(ConfigurationService.prototype[method],{kind:'method',name:method,static:false,private:false,
    addInitializer(initialize) { initializers.push(initialize) },
  })
}
