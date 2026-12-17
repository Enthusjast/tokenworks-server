/** One window-owned picker for signed school configuration. Only the private
 * Host connection receives the selected path; browser RPC receives no path or bytes.
 */
export function configurationPicker({dialog,getWindow,locale,focus}) {
  return windowPicker({dialog,getWindow,locale,focus,name:'Configuration picker',options:zh=>({title:zh?'导入学校签名配置':'Import signed school configuration',
    properties:['openFile'],filters:[{name:zh?'签名配置包':'Signed configuration package',extensions:['json']}]})})
}

/** One window-owned folder picker (old data import). The selected path goes only to the private Host connection. */
export function directoryPicker({dialog,getWindow,locale,focus}) {
  return windowPicker({dialog,getWindow,locale,focus,name:'Directory picker',options:zh=>({title:zh?'选择旧数据目录':'Choose the old data folder',
    properties:['openDirectory','dontAddToRecent']})})
}

function windowPicker({dialog,getWindow,locale,focus,name,options}) {
  let pending=null,closed=false
  return {
    async pick() {
      if(closed)throw Error(name+' is closed')
      if(pending!==null)return pending
      const window=getWindow()
      if(!window||window.isDestroyed())throw Error(name+' has no application window')
      focus()
      const zh=locale().startsWith('zh')
      pending=dialog.showOpenDialog(window,options(zh)).then(({canceled,filePaths})=>({path:closed||window.isDestroyed()||canceled?null:filePaths[0]??null}))
      try{return await pending}finally{pending=null}
    },
    close(){closed=true},
  }
}
