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
  selectPolicy(policy) { return this.startup.selectPolicy(policy) }
  confirmStartup() { return this.startup.confirmStartup() }
}
for (const method of ['status','check','download','importOffline','selectPolicy','confirmStartup']) {
  Remote(method)(ConfigurationService.prototype[method],{kind:'method',name:method,static:false,private:false,
    addInitializer(initialize) { initializers.push(initialize) },
  })
}
