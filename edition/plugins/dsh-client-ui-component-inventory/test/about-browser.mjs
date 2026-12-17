import {createServer} from 'node:http';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {buildReactBrowserBundle} from '../../../../tools/test/react-browser-bundle.mjs';
// Synthetic rendering regression. Real desktop UI is separately inspected with native automation.
const runtime=fileURLToPath(new URL('../../../../',import.meta.url));
const require=createRequire(join(runtime,'package.json'));
const {chromium}=require('playwright-core');
const {build}=await import(pathToFileURL(require.resolve('tsdown')));
const folder=await mkdtemp(join(tmpdir(),'tw-about-render-'));
const reactBundle=await buildReactBrowserBundle(folder,runtime);
const external=name=>name==='react'||name==='@deepseek-ai/dsh-client-ui-primitives';
await build({config:false,entry:{client:fileURLToPath(new URL('../src/client/index.ts',import.meta.url))},outDir:folder,format:'cjs',platform:'browser',dts:false,clean:false,
 define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{"MODE":"production"}'},
 alias:{'@chatecnu-work/dsh-component-inventory-native/remote':join(runtime,'edition/plugins/dsh-component-inventory/lib/typert.remote-client.js')},
 deps:{neverBundle:external,alwaysBundle:name=>!external(name)},outputOptions:{banner:'window.__ModuleLoader__.load({factory:(require)=>{',footer:'return module.exports;}});',intro:'var module={exports:{}};var exports=module.exports;'}});
const bundle=join(folder,'client.js');
const server=createServer(async(req,res)=>{
 res.setHeader('Content-Type',req.url==='/'?'text/html; charset=utf-8':'text/javascript');
 if(req.url==='/react.js'){res.end(await readFile(reactBundle));return}
 if(req.url==='/client.js'){res.end(await readFile(bundle));return}
 res.end(`<html><meta charset="utf-8"><div id="root"></div><script src="/react.js"></script><script>
 window.updateChecks=0;window.addEventListener('eduwork:open-updates',()=>window.updateChecks++);window.failInventory=true;window.dictionaries={};window.__ModuleLoader__={load({factory}){window.plugin=factory(name=>name==='react'?React:{Button:({children,...props})=>React.createElement('button',props,children),Tag:({children})=>React.createElement('span',null,children)})}};
 </script><script src="/client.js"></script><script>
 const release={productName:'Synthetic product',productVersion:'0.2.3',dshVersion:'0.2.0-rc.2',platform:'darwin-arm64',feedbackUrl:'https://git.example.test/team/project/-/issues/new',plugins:{builtin:['@institution/example-plugin'],community:[{name:'@michengai/dsh-btw',version:'0.1.15',repository:null}]}};
 const services={productComponents:{list:async()=>({ok:true,value:{release,components:[]}})},pluginInventory:{list:async()=>{if(window.failInventory)throw Error('synthetic outage');return {ok:true,value:{entries:[{moduleName:'@deepseek-ai/dsh-base',enabled:true},{moduleName:'@institution/example-plugin',enabled:true},{moduleName:'@michengai/dsh-btw',enabled:true},{moduleName:'user-plugin',enabled:true}]}}}}};
 const slots={inject:(name,fn)=>fn(),register:(options,Component)=>{ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Component,{...options.inject(),...Object.fromEntries(Object.entries(options.inject().hooks).map(([name,store])=>['use'+name[0].toUpperCase()+name.slice(1),selector=>React.useSyncExternalStore(store.subscribe,()=>selector(store.getSnapshot()))])),t:ctx.locale.bind(options.locale),renderSlot:()=>null}))}};
 const ctx={remote:{$mount:async()=>()=>{}},effect:fn=>fn(),locale:{register:(ns,copy)=>window.dictionaries[ns]=copy,bind:ns=>key=>window.dictionaries[ns].zh[key]||key,resolveText:x=>x},inject:(names,fn)=>{if(names.some(name=>!services[name.slice(7)]))return;const remote={};for(const name of names)remote[name.slice(7)]=services[name.slice(7)];fn({remote,locale:ctx.locale,slots,effect:fn=>fn(),on:()=>()=>{}})}};
 window.plugin.apply(ctx);
 </script></html>`);
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({headless:true,executablePath:process.env.TOKENWORKS_TEST_BROWSER});
try{
 const page=await browser.newPage();page.setDefaultTimeout(5000);const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('http://127.0.0.1:'+server.address().port);
 await page.getByRole('alert').waitFor().catch(error=>{console.error('Synthetic fixture errors:',errors);throw error});assert.equal(await page.getByRole('heading',{name:'插件来源',exact:true}).count(),1);
 await page.evaluate(()=>window.failInventory=false);await page.getByRole('button',{name:'重试',exact:true}).click();
 await page.getByText('DSH 官方',{exact:true}).waitFor();assert.equal(await page.getByText('1 个插件包',{exact:true}).count(),4);
 assert.match(await page.getByRole('link',{name:'反馈问题'}).getAttribute('href'),/^https:\/\/git.example.test\/team\/project\/-\/issues\/new/);
 assert.equal(await page.getByRole('button',{name:'检查更新',exact:true}).count(),0);
 assert.equal(await page.getByText('开发构建不连接软件更新源',{exact:true}).count(),1);
 assert.equal(await page.evaluate(()=>window.updateChecks),0);
 assert.deepEqual(errors,[]);
 console.log('PASS: plugin inventory failure is visible, retry renders four origin groups, feedback tracker preserved');
}finally{await browser.close();await new Promise(r=>server.close(r));await rm(folder,{recursive:true,force:true})}
