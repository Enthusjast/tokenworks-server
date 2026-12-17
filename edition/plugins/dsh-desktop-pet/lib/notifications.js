import {Service} from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import {NotificationRegistry} from './notification-registry.js'

/** Original notification registry on the current Loader configuration API. */
export default class Notifications extends Service {
  static inject=['settings']
  static Config=z.object({events:z.dict(z.boolean()).default({}).volatile()})
  constructor(ctx,config){
    super(ctx,'notifications')
    this.version=1
    ctx.effect(()=>ctx.settings.configure({auto:false}))
    this.registry=new NotificationRegistry({preferences:()=>config.events.get(),report:error=>ctx.logger.warn(`Plugin notification callback failed: ${error.message}`)})
    ctx.on('loader/volatile-update',()=>this.registry.changed())
    ctx.effect(()=>()=>this.registry.close())
  }
  register(ctx,definition){const handle=this.registry.register(definition);ctx.effect(()=>()=>handle.dispose());return handle}
}
