import {Service} from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import {z as wire} from 'zod'
import {readFileSync,closeSync} from 'node:fs'
import {DesktopAttention,notificationDefaults,observeDesktopAttention} from './attention.js'

const pickedConfiguration=wire.object({path:wire.string().min(1).max(32768).nullable()}).strict()
const directoryPickerFailure=()=>Object.assign(new Error('Native directory picker unavailable'),{code:'NATIVE_DIRECTORY_PICKER'})
const pickerFailure=()=>Object.assign(new Error('Native configuration picker unavailable'),{code:'NATIVE_CONFIGURATION_PICKER'})
const viewSchema=wire.object({sessionId:wire.string().max(256),openedKey:wire.string().max(600).optional(),
  visible:wire.array(wire.object({source:wire.string().max(96),scope:wire.string().max(256),target:wire.unknown()}).strict()).max(32).optional()}).strict()
const pipe=process.env.TOKENWORKS_DESKTOP_BRIDGE_FD
delete process.env.TOKENWORKS_DESKTOP_BRIDGE_FD
let shell={}
if(pipe!==undefined){
  if(pipe!=='4')throw Error('Invalid desktop bridge pipe')
  try{shell=JSON.parse(readFileSync(4,'utf8'))}finally{closeSync(4)}
  if(shell===null||typeof shell.baseURL!=='string'||typeof shell.token!=='string')throw Error('Invalid desktop bridge configuration')
  const address=new URL(shell.baseURL)
  if(address.protocol!=='http:'||address.hostname!=='127.0.0.1'||!address.port||address.pathname!=='/'||address.search||address.hash||address.username||address.password||!/^[a-f0-9]{64}$/.test(shell.token??''))throw Error('Invalid desktop bridge configuration')
}

/** Host-only services. Native bridge credentials never enter the remote API. */
export default class DesktopServices extends Service {
  static inject=['settings','sessions']
  static Config=z.object(Object.fromEntries(Object.entries(notificationDefaults).map(([key,value])=>[key,z.boolean().default(value).volatile()])))
  constructor(ctx,config){
    super(ctx,'desktopServices')
    this.bridge=shell
    ctx.effect(()=>ctx.settings.configure({auto:false}))
    const preferences=()=>Object.fromEntries(Object.keys(notificationDefaults).map(key=>[key,config[key].get()]))
    this.attention=new DesktopAttention({bridge:body=>this.notificationBridge(body),preferences,goal:sessionId=>{
      const agent=ctx.get('agents')?.get(sessionId)
      return agent&&ctx.get('goals')?.get(agent)
    }})
    observeDesktopAttention(ctx,this.attention)
    ctx.on('loader/volatile-update',()=>this.attention.changed())
    ctx.inject(['connection','webServer'],scope=>{
      scope.connection.rpc.handle('/tokenworks-desktop',async(endpoint,payload)=>{
        if(endpoint!=='notification-view')return {ok:false,error:{code:'not-found',message:'Unknown desktop operation',details:{}}}
        const parsed=viewSchema.safeParse(payload)
        if(!parsed.success)return {ok:false,error:{code:'invalid-input',message:'Invalid notification view',details:{}}}
        return {ok:true,value:await this.attention.view(parsed.data)}
      })
    })
    ctx.inject(['notifications'],inner=>{
      const registry=inner.notifications.registry
      registry.legacyPreferences=preferences
      this.attention.notifications=registry
      const flush=async()=>{
        await this.attention.flush()
        if(!this.attention.connected)throw Error('Desktop notifications unavailable')
        if(!this.attention.pluginSupported)throw Error('Desktop does not support plugin notification protocol 1')
      }
      const transport={ready:flush,flush}
      registry.transport=transport
      const unsubscribe=registry.subscribe(()=>this.attention.changed())
      this.attention.changed()
      inner.effect(()=>()=>{unsubscribe();registry.transport=undefined;this.attention.notifications=undefined;this.attention.changed()})
    })
  }
  async request(path,body,timeout){
    const response=await fetch(this.bridge.baseURL+path,{method:'POST',headers:{authorization:'Bearer '+this.bridge.token,'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(timeout)})
    if(!response.ok){
      // 桥接带回来的错误码要留着（connector-unavailable 等）：调用方据此决定是退回口令确认还是直接失败。
      const error=Error('Desktop request failed')
      const detail=await response.json().catch(()=>null)
      if(typeof detail?.error?.code==='string')error.code=detail.error.code
      throw error
    }
    return response.json()
  }
  notificationBridge(body){
    if(!this.bridge.baseURL)return Promise.reject(Error('Desktop notifications unavailable'))
    return this.request('/v1/extensions/attention',body,5000)
  }
  pet(body){
    if(!this.bridge.baseURL)return Promise.resolve({supported:false})
    return this.request('/v1/extensions/pet',body,10000)
  }
  async pickConfiguration(signal){
    if(!this.bridge.baseURL)throw pickerFailure()
    const response=await fetch(this.bridge.baseURL+'/v1/configuration/pick',{method:'POST',
      headers:{authorization:'Bearer '+this.bridge.token,'content-type':'application/json'},body:'{}',signal})
    if(!response.ok)throw pickerFailure()
    const result=pickedConfiguration.safeParse(await response.json())
    if(!result.success)throw pickerFailure()
    return result.data.path
  }
  // 系统文件夹选择框（旧数据导入）。取消返回 null；路径只交给 Host，界面不能指定目录。
  canPickDirectory(){return Boolean(this.bridge.baseURL)}
  async pickDirectory(signal){
    if(!this.bridge.baseURL)throw directoryPickerFailure()
    const response=await fetch(this.bridge.baseURL+'/v1/directory/pick',{method:'POST',
      headers:{authorization:'Bearer '+this.bridge.token,'content-type':'application/json'},body:'{}',signal})
    if(!response.ok)throw directoryPickerFailure()
    const result=pickedConfiguration.safeParse(await response.json())
    if(!result.success)throw directoryPickerFailure()
    return result.data.path
  }
  async openExternal(address){
    const url=new URL(address)
    if(url.protocol!=='https:'||url.username||url.password)throw Error('登录链接必须是无凭据的 HTTPS 地址')
    await this.request('/v1/login/open',{url:url.href},600000)
  }
  // 系统原生确认框（GATEWAY-SESSION-SECRET.md 选项 c）。网关上的 owner 身份可能被本机进程冒充，手机远程里扩大权限的动作
  // 由用户在主进程弹出的对话框里确认。没有桌面外壳（无界面的 dsh）时不可用，调用方据此拒绝。
  canConfirm(){return Boolean(this.bridge.baseURL)}
  async confirmAction(request){
    if(!this.bridge.baseURL)throw Error('Native confirmation is unavailable')
    const value=await this.request('/v1/confirm',request,600000)
    return value?.confirmed===true
  }
  // 系统凭据存储（Electron safeStorage），给手机远程包装电脑的私钥（tokenworks-remote，MOBILE-BRIDGE.md §9.2）。
  // 桌面外壳没有提供 bridge（例如无界面的 dsh）时一律不可用。数据都是 base64。
  async secureStorageStatus(){
    if(!this.bridge.baseURL)return {available:false,backend:'none'}
    try{
      const value=await this.request('/v1/secure-storage/status',{},5000)
      return {available:value?.available===true,backend:typeof value?.backend==='string'?value.backend:'unknown'}
    }catch{return {available:false,backend:'unknown'}}
  }
  async secureStorageEncrypt(data){
    if(!this.bridge.baseURL)throw Error('System credential storage is unavailable')
    const value=await this.request('/v1/secure-storage/encrypt',{data},5000)
    if(typeof value?.data!=='string')throw Error('System credential storage failed')
    return value.data
  }
  async secureStorageDecrypt(data){
    if(!this.bridge.baseURL)throw Error('System credential storage is unavailable')
    const value=await this.request('/v1/secure-storage/decrypt',{data},5000)
    if(typeof value?.data!=='string')throw Error('System credential storage failed')
    return value.data
  }
}
