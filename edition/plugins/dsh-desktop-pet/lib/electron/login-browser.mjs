/** Copy failed browser launches through the native clipboard, keeping authorization URLs out of the renderer. */
export function createLoginBrowser({shell,clipboard,dialog,getWindow,locale}){
  return async({url})=>{
    try{await shell.openExternal(url);return {opened:true}}
    catch{
      const zh=locale().startsWith('zh')
      const options={type:'info',title:zh?'学校登录':'School sign-in',
        message:zh?'无法打开浏览器，可复制登录链接后在浏览器中粘贴。':'Could not open the browser. Copy the sign-in link and paste it into your browser.',
        buttons:zh?['复制登录链接','取消']:['Copy sign-in link','Cancel'],defaultId:0,cancelId:1}
      const window=getWindow()
      const result=await (window?dialog.showMessageBox(window,options):dialog.showMessageBox(options))
      if(result.response!==0)throw Error('School sign-in browser cancelled')
      clipboard.writeText(url)
      return {opened:false,copied:true}
    }
  }
}
