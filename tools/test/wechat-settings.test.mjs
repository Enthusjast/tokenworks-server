import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {existsSync,readFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import vm from 'node:vm'
import {defaultConfig} from '../../edition/plugins/dsh-wechat/lib/config.js'
import {helpCatalog} from '../../edition/plugins/dsh-wechat/lib/help-catalog.js'

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..')
const require=createRequire(join(root,'package.json'))
const React=require('react'),{build}=require('esbuild')

// Official control sources: DSH 0.3 moved them under ui-primitives/src/client/.
function primitiveSource(name) {
  const base=join(process.env.TOKENWORKS_UPSTREAM_ROOT,'packages/client/ui-primitives/src')
  const current=join(base,'client',name+'.tsx')
  return existsSync(current)?current:join(base,name+'.tsx')
}

async function panel(run,{statusFailure=false,language='zh'}={}) {
  assert.ok(process.env.TOKENWORKS_UPSTREAM_ROOT,'Provide the official source root')
  const upstream=createRequire(join(process.env.TOKENWORKS_UPSTREAM_ROOT,'package.json'))
  const {JSDOM}=upstream('jsdom'),dom=new JSDOM('<div id="root"></div>',{url:'http://localhost'})
  const previous={window:globalThis.window,document:globalThis.document,IS_REACT_ACT_ENVIRONMENT:globalThis.IS_REACT_ACT_ENVIRONMENT}
  Object.assign(globalThis,{window:dom.window,document:dom.window.document,IS_REACT_ACT_ENVIRONMENT:true})
  const {createRoot}=require('react-dom/client')
  const view=createRoot(document.getElementById('root'))
  try {
    const built=await build({stdin:{contents:['Button','Input','Switch','SegmentedControl','Tooltip','IconChevronRightOutlineRegular','IconQuestionOutlineRegular'].map(name=>`export {${name}} from ${JSON.stringify(primitiveSource(name.startsWith('Icon')?'icons/index':name))}`).join('\n'),resolveDir:root},bundle:true,write:false,format:'cjs',platform:'browser',jsx:'automatic',external:['react','react/*','react-dom','react-dom/*'],loader:{'.module.css':'empty'}})
    const controls={exports:{}}
    vm.runInNewContext(built.outputFiles[0].text,{module:controls,exports:controls.exports,require,window,document,HTMLElement:window.HTMLElement,setTimeout,clearTimeout})
    const writes=[],pending=[],config={...defaultConfig(),cwd:'C:/synthetic-workspace',crossSessionNotify:false}
    let component,plugin
    window.localStorage.setItem('dsh-wechat/settings-open',JSON.stringify({connection:true,delivery:true}))
    window.__ModuleLoader__={load({factory}){plugin=factory(name=>name==='react'?React:controls.exports)}}
    const fetch=async(url,options)=>{
      if(url.endsWith('/status'))return {ok:!statusFailure,status:statusFailure?503:200,json:async()=>statusFailure?{message:'synthetic unavailable'}:{phase:'idle',config:{...config},users:[],monitorRunning:false}}
      if(url.endsWith('/help'))return {ok:true,status:200,json:async()=>({ok:true,catalog:helpCatalog()})}
      assert.equal(options.method,'POST')
      const body=JSON.parse(options.body),task=Promise.withResolvers()
      writes.push(body);pending.push({task,body})
      return task.promise
    }
    vm.runInNewContext(readFileSync(join(root,'edition/plugins/dsh-wechat/src/client.js'),'utf8'),{window,document,fetch,setInterval:()=>1,clearInterval(){},console})
    const dictionaries={}
    const bind=ns=>(key,params={})=>{
      const message=dictionaries[ns][language][key]
      assert.equal(typeof message,'string',`Missing ${language} message: ${key}`)
      return message.replace(/\{(\w+)\}/g,(_,name)=>String(params[name]))
    }
    plugin.apply({effect:fn=>fn(),locale:{register:(ns,dict)=>dictionaries[ns]=dict,bind},slots:{inject:(_,fn)=>fn(),register(options,Component){if(options.name==='settings.section')component=Component}}})
    await React.act(async()=>view.render(React.createElement(component,{t:bind('eduwork.wechat')})))
    const click=async node=>React.act(async()=>node.click())
    // React 19 removed react-dom/test-utils Simulate: set the value through the native setter React tracks,
    // then fire the input event its onChange listens to.
    const change=async(node,value)=>React.act(async()=>{
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value').set.call(node,value)
      node.dispatchEvent(new dom.window.Event('input',{bubbles:true}))
    })
    const settle=async(index,ok=true)=>React.act(async()=>{
      const {task,body}=pending[index]
      if(ok)Object.assign(config,body)
      task.resolve({ok:true,status:200,json:async()=>ok?{ok:true,config:{...config},message:'配置已保存'}:{ok:false,message:'synthetic save rejected'}})
    })
    const setLanguage=async next=>React.act(async()=>{
      language=next
      view.render(React.createElement(component,{t:bind('eduwork.wechat')}))
    })
    await run({writes,pending,config,click,change,settle,setLanguage})
  }finally{await React.act(async()=>view.unmount());dom.window.close();Object.assign(globalThis,previous)}
}

test('a switch saves only its own field and preserves drafts typed before and during the request',async()=>panel(async({writes,click,change,settle})=>{
  const cwd=[...document.querySelectorAll('input')].find(node=>node.placeholder==='F:\\work')
  await change(cwd,'C:/first-draft')
  const toggle=document.querySelector('[role="switch"][aria-label="跨会话决策推送"]')
  assert.ok(toggle,'Use the official accessible switch')
  await click(toggle)
  assert.deepEqual(writes,[{crossSessionNotify:true}])
  assert.equal(document.querySelector('[role="switch"][aria-label="跨会话决策推送"]').disabled,true)
  await change(cwd,'C:/later-draft')
  await settle(0)
  assert.equal(cwd.value,'C:/later-draft')
  assert.equal(document.querySelector('[role="switch"][aria-label="跨会话决策推送"]').getAttribute('aria-checked'),'true')
  assert.ok(document.querySelector('.wx_dirty'))
  await click([...document.querySelectorAll('button')].find(node=>node.textContent==='保存配置'))
  assert.deepEqual(writes[1],{cwd:'C:/later-draft'})
  await change(cwd,'C:/newest-draft')
  await settle(1)
  assert.equal(cwd.value,'C:/newest-draft')
  assert.ok(document.querySelector('.wx_dirty'))
}))

test('a rejected settings write leaves the switch unchanged and exposes the error',async()=>panel(async({writes,click,settle})=>{
  const toggle=document.querySelector('[role="switch"][aria-label="跨会话决策推送"]')
  assert.ok(toggle,'Use the official accessible switch')
  await click(toggle)
  assert.deepEqual(writes,[{crossSessionNotify:true}])
  await settle(0,false)
  assert.equal(toggle.getAttribute('aria-checked'),'false')
  assert.match(document.querySelector('[role="alert"]').textContent,/synthetic save rejected/)
  assert.equal(toggle.disabled,false)
}))

test('status failures are visible instead of an indefinitely empty settings form',async()=>panel(async()=>{
  assert.match(document.querySelector('[role="alert"]').textContent,/synthetic unavailable/)
},{statusFailure:true}))

test('saving an empty numeric field restores its confirmed value without sending an empty patch',async()=>panel(async({writes,click,change,config})=>{
  // 0.17.0 removed the card timeout field; the rate limit is the connection group's numeric field now.
  const rate=document.querySelector('input[aria-label="每分钟推送上限"]')
  assert.ok(rate,'Rate limit input is rendered')
  await change(rate,'')
  const save=[...document.querySelectorAll('button')].find(node=>node.textContent==='保存配置')
  assert.equal(save.disabled,false)
  await click(save)
  assert.equal(rate.value,String(config.sendWechatRateLimitPerMinute))
  assert.deepEqual(writes,[])
  assert.equal(document.querySelector('.wx_dirty'),null)
  assert.match(document.querySelector('[role="status"]').textContent,/恢复/)
}))

test('the status selector saves one enum value and shows the confirmed selection',async()=>panel(async({writes,click,settle})=>{
  const detailed=document.querySelector('#wx_statusMode-full')
  assert.equal(detailed.getAttribute('aria-selected'),'false')
  await click(detailed)
  assert.deepEqual(writes,[{statusMode:'full'}])
  assert.equal(detailed.disabled,true)
  await settle(0)
  assert.equal(detailed.getAttribute('aria-selected'),'true')
  assert.equal(document.querySelector('#wx_statusMode-brief').getAttribute('aria-selected'),'false')
  assert.equal(document.querySelector('.wx_dirty'),null)
}))

test('the work-steps selector saves one enum value, concise by default',async()=>panel(async({writes,click,settle})=>{
  assert.equal(document.querySelector('#wx_workSteps-concise').getAttribute('aria-selected'),'true')
  const minimal=document.querySelector('#wx_workSteps-minimal')
  await click(minimal)
  assert.deepEqual(writes,[{workSteps:'minimal'}])
  await settle(0)
  assert.equal(minimal.getAttribute('aria-selected'),'true')
  assert.equal(document.querySelector('#wx_workSteps-concise').getAttribute('aria-selected'),'false')
}))

test('English settings expand, save and search command help with localized feedback',async()=>panel(async({click,change,settle,writes})=>{
  assert.match(document.body.textContent,/Not signed in/)
  assert.match(document.querySelector('.wx_group_summary').textContent,/Folder set · 10\/min · Allowlist: unrestricted/)
  for(const button of [...document.querySelectorAll('.wx_group_head[aria-expanded="false"]')])await click(button)
  assert.ok(document.querySelector('input[aria-label="Attachment wait (ms)"]'))
  assert.ok(document.querySelector('textarea[aria-label="Incoming allowlist"]'))
  await click(document.querySelector('#wx_statusMode-full'))
  assert.deepEqual(writes,[{statusMode:'full'}])
  await settle(0)
  assert.equal(document.querySelector('[role="status"]').textContent,'Configuration saved')
  await click(document.querySelector('.wx_help_btn'))
  const search=document.querySelector('input[aria-label="Search commands"]')
  await change(search,'/merge')
  const command=[...document.querySelectorAll('.wx_cmd')].find(node=>node.querySelector('.wx_cmd_name').textContent==='/merge')
  assert.ok(command)
  await click(command.querySelector('.wx_cmd_open'))
  assert.ok(command.querySelector('button[title="Copy this example"]'))
  await change(search,'no-such-command-20261104')
  assert.equal(document.querySelector('.wx_help_empty').textContent,'No commands match “no-such-command-20261104”. Try another term or clear the search.')
},{language:'en'}))

test('switching language retranslates saved feedback and keeps an unrelated draft',async()=>panel(async({click,change,settle,setLanguage,writes})=>{
  const cwd=document.querySelector('input[aria-label="工作目录"]')
  await change(cwd,'C:/unsaved-language-test')
  await click(document.querySelector('#wx_statusMode-full'))
  await settle(0)
  assert.equal(document.querySelector('[role="status"]').textContent,'配置已保存')
  await setLanguage('en')
  assert.equal(document.querySelector('[role="status"]').textContent,'Configuration saved')
  assert.equal(document.querySelector('input[aria-label="Working folder"]').value,'C:/unsaved-language-test')
  assert.ok(document.querySelector('.wx_dirty'))
  assert.deepEqual(writes,[{statusMode:'full'}])
}))

test('open command help changes language, keeps executable examples and searches translated descriptions',async()=>panel(async({click,change,setLanguage,writes})=>{
  await click(document.querySelector('.wx_help_btn'))
  await click(document.querySelector('.wx_help_toggle'))
  const catalog=helpCatalog()
  assert.equal(document.querySelectorAll('.wx_cmd').length,catalog.commands.length)
  await setLanguage('en')
  assert.equal(document.querySelectorAll('.wx_cmd_group').length,catalog.groups.length)
  assert.deepEqual([...document.querySelectorAll('.wx_cmd_example_line')].map(node=>node.textContent),catalog.commands.flatMap(entry=>entry.examples.map(example=>example.line)))
  for(const node of document.querySelectorAll('.wx_cmd_sum,.wx_cmd_usage,.wx_cmd_example_note,.wx_cmd_group_title,.wx_cmd_group_blurb,.wx_help_intro,.wx_help_footer')) {
    assert.ok(node.textContent.trim())
    assert.doesNotMatch(node.textContent,/\p{Script=Han}/u)
  }
  const merge=document.querySelector('#wx_cmd_merge')
  assert.match(merge.querySelectorAll('.wx_cmd_example_note')[4].textContent,/Keep adding without sending/)
  assert.match(merge.querySelectorAll('.wx_cmd_example_note')[5].textContent,/Submit immediately/)
  await change(document.querySelector('input[aria-label="Search commands"]'),'held in minimal')
  assert.ok([...document.querySelectorAll('.wx_cmd_name')].some(node=>node.textContent==='/flush'))
  await setLanguage('zh')
  assert.ok(document.querySelector('.wx_help_empty'))
  await change(document.querySelector('input[aria-label="搜索指令"]'),'暂存的结论')
  assert.ok([...document.querySelectorAll('.wx_cmd_name')].some(node=>node.textContent==='/flush'))
  assert.deepEqual(writes,[])
}))
