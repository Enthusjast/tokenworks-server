import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {mkdtemp,readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {buildReactBrowserBundle} from '../../../../tools/test/react-browser-bundle.mjs'
const runtime=process.env.EDUWORK_TEST_RUNTIME
const require=createRequire(runtime+'/package.json'),{chromium}=require('playwright-core')
const reactBundle=await buildReactBrowserBundle(await mkdtemp(join(tmpdir(),'tw-wechat-react-')),runtime)
const server=createServer(async(req,res)=>{
 res.setHeader('content-type',req.url==='/'?'text/html;charset=utf-8':'text/javascript')
 if(req.url==='/react.js'){res.end(await readFile(reactBundle));return}
 if(req.url==='/client.js'){res.end(await readFile(new URL('../lib/client.js',import.meta.url)));return}
 res.end(`<html><meta charset="utf-8"><body style="--dsw-alias-label-primary:#fff;--dsw-alias-bg-layer-1:#242424;background:#171717;font:14px sans-serif"><div id="root" style="max-width:460px"></div><script src="/react.js"></script><script>
 window.localeId='zh';window.entries={};window.dicts={};window.__ModuleLoader__={load({factory}){window.plugin=factory(()=>React)}};
 </script><script src="/client.js"></script><script>
 const ctx={effect:fn=>fn(),locale:{register:(ns,dict)=>window.dicts[ns]=dict,bind:ns=>key=>window.dicts[ns][window.localeId][key]},slots:{inject:(n,fn)=>fn(),register:(options,Component)=>{entries[options.name]={options,Component}}}};
 plugin.apply(ctx);
 window.renderNotice=(kind,text)=>{const e=entries['conversation.chat.commandview'];ReactDOM.createRoot(document.querySelector('#root')).render(React.createElement(e.Component,{node:{outcome:{kind,text}},t:ctx.locale.bind(e.options.locale)}))};
 renderNotice('success','已绑定当前会话。\\n当前会话：synthetic-session\\n微信操作：/s list、/s switch 2');
 </script></html>`)
})
await new Promise(r=>server.listen(0,'127.0.0.1',r))
const browser=await chromium.launch({headless:true,executablePath:process.env.EDUWORK_TEST_BROWSER})
try {
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message))
 await page.goto(`http://127.0.0.1:${server.address().port}`)
 await page.getByRole('status').waitFor()
 assert.equal(await page.evaluate(()=>entries['settings.section'].options.label()),'微信')
 assert.equal(await page.getByRole('status').evaluate(e=>getComputedStyle(e).fontSize),'14px')
 assert.equal(await page.getByRole('status').evaluate(e=>getComputedStyle(e).color),'rgb(255, 255, 255)')
 assert.ok(await page.getByText('已绑定当前会话。',{exact:false}).isVisible())
 assert.equal(await page.getByRole('status').evaluate(e=>getComputedStyle(e.lastElementChild).whiteSpace),'pre-wrap')
 await page.evaluate(()=>localeId='en')
 assert.equal(await page.evaluate(()=>entries['settings.section'].options.label()),'WeChat')
 assert.equal(await page.evaluate(()=>entries['conversation.chat.commandview'].options.key),'wechat')
 assert.deepEqual(errors,[])
 await page.screenshot({path:join(tmpdir(),'eduwork-wechat-binding-notice.png')})
 console.log('PASS: localized WeChat entry and readable expanded command result card')
} finally {await browser.close();await new Promise(r=>server.close(r))}
