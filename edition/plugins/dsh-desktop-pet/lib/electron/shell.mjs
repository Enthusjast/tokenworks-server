import {Notification,dialog,shell,clipboard,safeStorage,systemPreferences} from 'electron'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createDesktopPet} from './desktop-pet.mjs'
import {TaskNotifications,nativeNotificationAdapter} from './task-notifications.mjs'
import {startPetBridge} from './bridge.mjs'
import {configurationPicker,directoryPicker} from './configuration-picker.mjs'
import {createLoginBrowser} from './login-browser.mjs'
import {createSecureStorage} from './secure-storage.mjs'
import {nativeConfirm,validateConfirmRequest} from './native-confirm.mjs'
import {createConnectorClient} from './connector-client.mjs'
import {createCapabilityHandlers} from './capabilities.mjs'
import {createSelfSignedCertificate,ensureDeviceKey} from './device-certificate.mjs'
import {deviceIdOf} from '../connector-protocol.mjs'

// 原生确认框只认识既有种类；连接器的通用确认走下面的取消优先对话框。
const KNOWN_CONFIRM_KINDS=new Set(['trust-device','open-workspace','set-channel','reset-identity','clear-enroll-block'])

/** The school desktop's existing pet and notification policy, with a private Host connection. */
export async function startDesktopCompanion({packageRoot,userData,locale,productName,focus,foreground,getTray,getWindow,action,changed,log}){
  let pet,closing
  const adapter=nativeNotificationAdapter({platform:process.platform,Notification,getTray,productName,
    activate:key=>notifications.activate(key),show:focus,failed:()=>{notifications.delivery='unavailable'}})
  const notifications=new TaskNotifications({foreground,show:focus,publish:value=>adapter.publish(value),dismiss:()=>adapter.dismiss(),
    changed:()=>{pet.update(notifications);changed()}})
  const menu=()=>{
    const zh=locale().startsWith('zh')
    return [...notifications.menu(),...(notifications.items.size?[{type:'separator'}]:[]),
      {label:pet.shown?(zh?'隐藏桌宠':'Hide pet'):(zh?'显示桌宠':'Show pet'),enabled:pet.available,click:()=>{
        if(pet.enabled&&!pet.shown)pet.retry();else action(pet.enabled?'hide':'show')
      }},
      {label:zh?'桌宠设置':'Pet settings',click:()=>{focus();action('settings')}},
    ]
  }
  pet=createDesktopPet({packageRoot,preload:fileURLToPath(new URL('./preload-pet.cjs',import.meta.url)),
    stateFile:join(userData,'desktop-pet.json'),locale:locale(),open:key=>notifications.activate(key),contextMenu:menu,changed,log})
  let bridge
  const picker=configurationPicker({dialog,getWindow,locale,focus}),folders=directoryPicker({dialog,getWindow,locale,focus})
  const openLogin=createLoginBrowser({shell,clipboard,dialog,getWindow,locale})
  const confirm=nativeConfirm({dialog,getWindow,locale,focus})
  const genericConfirm=async request=>{
    const zh=locale().startsWith('zh'),window=getWindow()
    focus()
    const options={type:'warning',title:request.title,message:request.title,detail:request.detail,
      buttons:[zh?'取消':'Cancel',zh?'确认':'Confirm'],defaultId:0,cancelId:0,noLink:true}
    const usable=window&&!window.isDestroyed()
    const {response}=await (usable?dialog.showMessageBox(window,options):dialog.showMessageBox(options))
    return response===1
  }
  // 能力处理只构造一次：连接器重连时沿用同一组本机资源。
  const handlers=createCapabilityHandlers({
    // createLoginBrowser 的入参是 {url}，而能力处理器已把协议参数拆成 URL 字符串。
    openExternal:url=>openLogin({url}),
    pickDirectory:()=>folders.pick(),
    // 原生确认框的文案由种类决定，字段不齐的请求先过它自己的校验，免得对话框里出现「undefined」。
    confirm:request=>(KNOWN_CONFIRM_KINDS.has(request.kind)?confirm.confirm(validateConfirmRequest(request)):genericConfirm(request)),
    notify:({title,body,silent})=>{new Notification({title,body,silent:silent===true}).show()},
    clipboard:{readText:()=>clipboard.readText(),writeText:text=>clipboard.writeText(text)},
    microphone:{status:()=>systemPreferences.getMediaAccessStatus('microphone')},
    secureStorage:createSecureStorage({safeStorage,platform:process.platform}),
  })
  let client
  // 连接器是可选能力：配置坏了只记日志，本机 bridge 仍须启动。
  if(process.env.TOKENWORKS_CONNECTOR){
    try{
      const settings=JSON.parse(readFileSync(process.env.TOKENWORKS_CONNECTOR,'utf8'))
      const {endpoint,capabilities}=settings
      const {privateKey}=ensureDeviceKey(settings.deviceKeyFile??join(userData,'connector-device.pem'))
      const deviceId=deviceIdOf(privateKey)
      const endpointWithIdentity=endpoint.host?{...endpoint,cert:createSelfSignedCertificate(privateKey,{commonName:deviceId}),
        key:privateKey.export({type:'pkcs8',format:'pem'})}:endpoint
      const appVersion=JSON.parse(readFileSync(join(packageRoot,'package.json'),'utf8')).version
      client=createConnectorClient({endpoint:endpointWithIdentity,device:{privateKey,name:settings.name??productName,platform:process.platform,appVersion},capabilities,handlers,
        confirm:genericConfirm,
        migrate:()=>{throw Object.assign(new Error('credential export is not wired in the Electron shell yet'),{code:'not-supported'})},
        onStatus:status=>log(status)})
    }catch(error){client=undefined;log(error)}
  }
  try{bridge=await startPetBridge({pet:body=>pet.handle(body),attention:body=>notifications.handle(body),configuration:()=>picker.pick(),directory:()=>folders.pick(),openLogin,secureStorage:createSecureStorage({safeStorage}),confirm,log,
    ...(client?{connector:{status:()=>client.status(),migrate:(kind,bundle)=>client.migrate(kind,bundle).catch(error=>({ok:false,outcome:error?.code??'failed'}))}}:{})})}
  catch(error){client?.close();pet.close();notifications.close();throw error}
  return {
    connection:{baseURL:bridge.baseURL,token:bridge.token},
    start:()=>pet.start(),menu,
    balloonClick:()=>adapter.balloonClick(),balloonClosed:()=>adapter.balloonClosed(),
    close(){return closing??=(async()=>{picker.close();folders.close();confirm.close();pet.close();notifications.close();await client?.close();await bridge.close()})()},
  }
}
