// SSH 远程执行开关的宿主服务：设置页经 typert 调这里，这里经官方插件管理启停 exec-host bundle。
// 审计照 tokenworks-remote 的本地审计形状：按天 jsonl、0600、只记动作/时间/结果，180 天清理。
import {Remote,TypertRemoteService} from '@deepseek-ai/dsh-typert-protocol'
import {appendFile,mkdir,readdir,rm} from 'node:fs/promises'
import path from 'node:path'
import {ExecHostSwitch} from './exec-host-switch.js'

const initializers=[]
const DAY_MS=86_400_000

// 审计写盘：模块级函数而非私有方法。经 RPC 调用的方法不能用 JS 私有成员（#x）——DSH 通过 Proxy 调服务，
// 私有成员穿不过 Proxy，会报「Receiver must be an instance of class」（同 tokenworks-remote/lib/index.js 的已知教训）。
async function writeAudit(directory,event,result) {
  if (!directory) return
  const time=new Date()
  const line=`${JSON.stringify({time:time.toISOString(),event,ok:result.ok===true,...(result.reason?{reason:String(result.reason).slice(0,200)}:{})})}\n`
  try {
    await mkdir(directory,{recursive:true,mode:0o700})
    await appendFile(path.join(directory,`${time.toISOString().slice(0,10)}.jsonl`),line,{mode:0o600})
    const cutoff=new Date(time.getTime()-180*DAY_MS).toISOString().slice(0,10)
    for (const name of await readdir(directory)) {
      if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)&&name.slice(0,10)<cutoff) await rm(path.join(directory,name),{force:true})
    }
  } catch {/* 审计写失败不影响开关结果。 */}
}

export default class ExecHostService extends TypertRemoteService {
  constructor(ctx,home) {
    super(ctx,'tokenworksExecHost')
    for (const initialize of initializers) initialize.call(this)
    this.switch=new ExecHostSwitch(()=>ctx.get('pluginManager'))
    this.auditDirectory=home?path.join(home,'tokenworks-desktop','audit'):undefined
  }

  status() { return this.switch.status() }

  async setEnabled(enabled) {
    const result=await this.switch.setEnabled(enabled)
    await writeAudit(this.auditDirectory,enabled?'exec-host-enable':'exec-host-disable',result)
    return result
  }
}
for (const method of ['status','setEnabled']) {
  Remote(method)(ExecHostService.prototype[method],{kind:'method',name:method,static:false,private:false,
    addInitializer(initialize) { initializers.push(initialize) },
  })
}