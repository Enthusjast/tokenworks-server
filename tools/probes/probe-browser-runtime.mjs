// Real Chromium and official tool execution against an isolated synthetic site.
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createRequire} from 'node:module'
import {mkdtemp,mkdir,readFile,readdir} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {loadNativeToolRoot,mountSessionLayer} from './probe-host-compat.mjs'

if(!process.argv[2])throw Error('Provide the built campus directory')
const build=resolve(process.argv[2]),root=resolve(import.meta.dirname,'../..')
const require=createRequire(join(root,'package.json'))
const load=name=>import(pathToFileURL(require.resolve(name)))
const {Context}=await load('@deepseek-ai/cordis')
const browser=await import(pathToFileURL(join(build,'node_modules/@chatecnu-work/dsh-tool-browser/lib/index.js')))
const media=await import(pathToFileURL(join(build,'node_modules/@eduwork/dsh-artifact-services/lib/runtime.js')))
const originalBrowser=process.env.DSH_MEDIA_BROWSER
process.env.DSH_MEDIA_BROWSER=media.bundledBrowser
const directory=await mkdtemp(join(root,'.local/browser-host-probe-')),workspace=join(directory,'workspace')
await mkdir(workspace)
let requests=0,clicks=0
const server=createServer((req,res)=>{
 requests++
 const url=new URL(req.url,'http://localhost')
 if(url.pathname==='/clicked'){clicks++;res.end('clicked');return}
 if(url.pathname==='/set')res.setHeader('Set-Cookie','browser_fixture=isolated; Path=/; Max-Age=3600')
 res.setHeader('Content-Type','text/html')
 res.end(`<html><title>Browser migration fixture</title><body><h1>Browser fixture</h1><p>${req.headers.cookie??'no cookie'}</p><label>Message<input aria-label="Message"></label><button onclick="fetch('/clicked');this.textContent='Done'">Confirm</button><a href="/next">Next page</a></body></html>`)
})
await new Promise(done=>server.listen(0,'127.0.0.1',done))
const base=`http://127.0.0.1:${server.address().port}`,contexts=[]
async function host(home){
 const ctx=new Context();contexts.push(ctx)
 // 0.3: the prompt service needs sessionProjections over a sessionData provider.
 await mountSessionLayer(ctx,load)
 for(const name of ['@deepseek-ai/dsh-system-prompt','@deepseek-ai/dsh-tools','@deepseek-ai/dsh-browser-use'])await ctx.plugin((await load(name)).default)
 await ctx.plugin(await loadNativeToolRoot(load))
 await ctx.plugin((await load('@deepseek-ai/dsh-fs-local')).default,{cwd:workspace})
 let preset='workspace-write'
 ctx.provide('permissionPresets',{current:()=>preset})
 ctx.provide('profileContext',{home})
 await ctx.plugin(browser)
 assert.equal(ctx.browserUse.providerName,'tokenworks-managed')
 assert.throws(()=>ctx.browserUse.register('second-provider'),/already registered/)
 const agents=new Map()
 const agent=id=>{
  if(!agents.has(id))agents.set(id,{id,ctx,session:{id,header:{id,cwd:workspace}}})
  return agents.get(id)
 }
 return {ctx,allow:()=>{preset='danger-full-access'},agent,
  async call(id,args,signal=new AbortController().signal){
   const response=await ctx.tools.execute({calls:[{type:'tool-call',id:'browser-probe',name:'browser',arguments:JSON.stringify(args)}],agent:agent(id),signal})
   return response.results[0].result
  },
 }
}
const ok=result=>{assert.equal(result.isError,false,JSON.stringify(result));return result.value}
try{
 const home=join(directory,'first'),a=await host(home)
 const denied=await a.call('a',{action:'navigate',url:base})
 assert.equal(denied.isError,true)
 assert.equal(requests,0,'Denied private navigation must not start a browser or request')
 a.allow()
 assert.match(ok(await a.call('a',{action:'navigate',url:base+'/set'})).text,/Browser fixture/)
 assert.match(ok(await a.call('a',{action:'navigate',url:base})).text,/browser_fixture=isolated/)
 assert.match(ok(await a.call('b',{action:'navigate',url:base})).text,/no cookie/)
 ok(await a.call('a',{action:'type',text:'Message',value:'Synthetic browser acceptance'}))
 assert.match(ok(await a.call('a',{action:'click',text:'Confirm'})).text,/Done/)
 assert.equal(clicks,1)
 const capture=ok(await a.call('a',{action:'screenshot'}))
 assert.equal((await readFile(join(workspace,capture.path))).subarray(1,4).toString(),'PNG')
 const initial=ok(await a.call('a',{action:'tabs'})).tabs[0].tabId
 ok(await a.call('a',{action:'new_tab'}))
 assert.equal(ok(await a.call('a',{action:'tabs'})).tabs.length,2)
 ok(await a.call('a',{action:'select_tab',tabId:initial}))
 const cancel=new AbortController()
 const pending=a.call('a',{action:'click',text:'Absent target'},cancel.signal)
 // Wait until the tool starts, then cancel its in-flight Playwright locator wait.
 setTimeout(()=>cancel.abort(new Error('Synthetic user stop')),200)
 const stopped=await pending
 assert.equal(stopped.isError,true)
 assert.equal(clicks,1)
 const stale=await a.call('a',{action:'click',text:'Confirm'})
 assert.equal(stale.isError,true,'Stopped browser cannot accept an action on its old target')
 assert.match(ok(await a.call('a',{action:'snapshot'})).url,/about:blank/)
 await a.ctx.fiber.dispose()
 const resumed=await host(home);resumed.allow()
 assert.match(ok(await resumed.call('a',{action:'navigate',url:base})).text,/browser_fixture=isolated/)
 const separate=await host(join(directory,'second'));separate.allow()
 assert.match(ok(await separate.call('a',{action:'navigate',url:base})).text,/no cookie/)
 assert.equal((await readdir(join(home,'browser-profile/sessions'))).length,2)
 console.log('Browser runtime passed: official tool permission denial, real Chromium navigation/fill/click/PNG/tabs, live cancellation, profile resume and isolated homes. Synthetic local pages only; no school model or external site tested.')
}finally{
 for(const ctx of contexts.reverse())await ctx.fiber.dispose()
 await new Promise(done=>server.close(done))
 if(originalBrowser===undefined)delete process.env.DSH_MEDIA_BROWSER
 else process.env.DSH_MEDIA_BROWSER=originalBrowser
}
