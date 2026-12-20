import {Notification,dialog,shell,clipboard,safeStorage} from 'electron'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createDesktopPet} from './desktop-pet.mjs'
import {TaskNotifications,nativeNotificationAdapter} from './task-notifications.mjs'
import {startPetBridge} from './bridge.mjs'
import {configurationPicker,directoryPicker} from './configuration-picker.mjs'
import {createLoginBrowser} from './login-browser.mjs'
import {createSecureStorage} from './secure-storage.mjs'
import {nativeConfirm} from './native-confirm.mjs'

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
  try{bridge=await startPetBridge({pet:body=>pet.handle(body),attention:body=>notifications.handle(body),configuration:()=>picker.pick(),directory:()=>folders.pick(),openLogin,secureStorage:createSecureStorage({safeStorage}),confirm,log})}
  catch(error){pet.close();notifications.close();throw error}
  return {
    connection:{baseURL:bridge.baseURL,token:bridge.token},
    start:()=>pet.start(),menu,
    balloonClick:()=>adapter.balloonClick(),balloonClosed:()=>adapter.balloonClosed(),
    close(){return closing??=(async()=>{picker.close();folders.close();confirm.close();pet.close();notifications.close();await bridge.close()})()},
  }
}
