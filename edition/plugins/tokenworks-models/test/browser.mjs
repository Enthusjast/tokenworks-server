import { createServer } from 'node:http'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { buildReactBrowserBundle } from '../../../../tools/test/react-browser-bundle.mjs'
const runtime = process.env.EDUWORK_TEST_RUNTIME
assert.ok(runtime && process.env.EDUWORK_TEST_BROWSER, 'Set EDUWORK_TEST_RUNTIME and EDUWORK_TEST_BROWSER')
const require = createRequire(runtime + '/package.json')
const { chromium } = require('playwright-core')
const { build } = require('esbuild')
const fixture = await mkdtemp(join(tmpdir(), 'tokenworks-model-hierarchy-'))
const reactBundle = await buildReactBrowserBundle(fixture, runtime)
await build({ entryPoints: [new URL('../../../../../EduWork/packages/dsh-oidc/src/client/managed-provider.ts', import.meta.url).pathname], outfile: join(fixture, 'organization.js'), bundle: true, format: 'iife', globalName: 'organization', platform: 'browser', external: ['react'], banner: { js: 'var require = () => window.React;' } })
const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', req.url === '/' ? 'text/html; charset=utf-8' : 'text/javascript')
  if (req.url === '/react.js') { res.end(await readFile(reactBundle)); return }
  if (req.url === '/organization.js') { res.end(await readFile(join(fixture, 'organization.js'))); return }
  if (req.url === '/client.js') { res.end(await readFile(new URL('../lib/client.js', import.meta.url))); return }
  res.end(`<html lang="zh-CN"><meta charset="utf-8"><div id="root"></div><script src="/react.js"></script><script>
const primitive=tag=>React.forwardRef(({variant,size,icon,tone,state,...props},ref)=>React.createElement(tag,{...props,ref}));
window.__ModuleLoader__={load:({factory})=>window.plugin=factory(name=>name==='react'?React:name==='@deepseek-ai/dsh-client-ui-primitives'?{Button:primitive('button'),Input:primitive('input'),Tag:primitive('span'),StateDot:primitive('span')}:null)};
</script><script src="/client.js"></script><script src="/organization.js"></script><script>
window.value={provider:'synthetic',ready:true,personal:false,models:[{id:'example',name:'Synthetic model',description:'简短介绍',details:'完整介绍和限制',capabilities:{tools:true,reasoning:true,vision:true},reasoningEfforts:['low','high'],defaultReasoningEffort:'high',contextWindow:262000,maxOutputTokens:32768,minimumContext:118980,effectiveContext:262000,savedContext:null,adjustable:true,overrideApplied:false},{id:'missing-output',name:'Missing output',description:null,details:null,capabilities:{tools:false,reasoning:false,vision:false},reasoningEfforts:[],defaultReasoningEffort:null,contextWindow:1000000,maxOutputTokens:null,minimumContext:null,effectiveContext:1000000,savedContext:null,adjustable:false,overrideApplied:false}]};
window.failure=false;window.writes=0;
const remote={list:async()=>window.failure?{ok:false,error:{message:'synthetic outage'}}:{ok:true,value:structuredClone(window.value)},setContext:async(id,limit)=>{window.writes++;const row=window.value.models.find(r=>r.id===id);row.savedContext=limit;row.effectiveContext=limit??row.contextWindow;row.overrideApplied=limit!==null;return {ok:true,value:structuredClone(window.value)}}};
window.store=window.plugin.createModelStore(remote);
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(React.Fragment,null,React.createElement(organization.ManagedProviderCard,{t:key=>key,configuration:{profiles:[],configFile:{canOpen:false,path:'synthetic.jsonc'}},service:{management:async()=>({profiles:[{id:'ustc',displayName:'中国科学技术大学',baseURL:'https://example.invalid',configured:true,enabled:true,runtime:{models:[]}},{id:'other',displayName:'Other organization',baseURL:'https://example.invalid',configured:true,enabled:false,runtime:{models:[]}}],capabilities:{}}),status:async()=>({}),accountSnapshot:()=>({state:'connected'}),subscribeAccounts:()=>()=>{}},renderModelDetails:profile=>profile.id==='ustc'?React.createElement(window.plugin.SchoolModels,{store}):null}),React.createElement('div',{id:'summary'},React.createElement(window.plugin.ModelSummary,{store,provider:'synthetic',model:'example'}))));
store.refresh();
</script></html>`)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({ headless: true, executablePath: process.env.EDUWORK_TEST_BROWSER })
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 1000 } })
  page.setDefaultTimeout(5000)
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  await page.goto('http://127.0.0.1:' + server.address().port)
  const row = page.locator('[data-tokenworks-model="example"]')
  // 卡片平时只显示简短介绍，「详情」里才有完整介绍、上限和本机上下文上限。
  await row.getByText('简短介绍', { exact: true }).waitFor()
  await row.getByRole('button', { name: '详情', exact: true }).click()
  await row.getByText('完整介绍和限制', { exact: true }).waitFor()
  assert.equal(await page.locator('#summary').getByText('简短介绍', { exact: true }).count(), 0)
  // Only the enabled school profile renders details; the other profile does not.
  const details = page.locator('[data-tokenworks-model-details]')
  assert.equal(await details.count(), 1)
  assert.equal(await page.getByRole('heading', { name: '学校提供的模型' }).count(), 0)
  assert.equal(await page.getByRole('link', { name: '大模型公共服务平台', exact: true }).getAttribute('href'), 'https://llm.ustc.edu.cn/')
  const missing = page.locator('[data-tokenworks-model="missing-output"]')
  await missing.getByRole('button', { name: '详情', exact: true }).click()
  assert.equal(await missing.getByRole('spinbutton').isDisabled(), true)
  // 整组只有一个保存按钮，有改动才出现。
  const save = details.getByRole('button', { name: '保存', exact: true })
  assert.equal(await save.count(), 0)
  await row.getByRole('spinbutton').fill('131072')
  await save.click()
  await details.getByRole('status').filter({ hasText: '已保存' }).waitFor()
  await page.locator('#summary').getByText(/上下文长度 131\.1K/).waitFor()
  await row.getByRole('button', { name: '恢复默认', exact: true }).click()
  await save.click()
  await page.locator('#summary').getByText(/上下文长度 262K/).waitFor()
  await row.getByRole('spinbutton').fill('999999')
  await row.getByRole('alert').waitFor()
  assert.equal(await save.isDisabled(), true, '超出学校上限时不能保存')
  assert.equal(await page.evaluate(() => window.writes), 2)
  await row.getByRole('button', { name: '恢复默认', exact: true }).click()
  await page.evaluate(() => { window.failure = true; return store.refresh() })
  await page.getByRole('alert').getByText('synthetic outage', { exact: true }).waitFor()
  await page.evaluate(() => { window.failure = false })
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await page.waitForFunction(() => !store.getSnapshot().error)
  await page.evaluate(() => { document.documentElement.lang = 'en' })
  await page.getByRole('region', { name: 'Model details' }).waitFor()
  await page.setViewportSize({ width: 360, height: 1000 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await page.evaluate(() => store.reset())
  await page.waitForFunction(() => document.querySelectorAll('[data-tokenworks-model]').length === 0)
  await page.evaluate(async () => {
    let releaseRead
    const slowRead = new Promise(resolve => { releaseRead = resolve })
    const isolated = plugin.createModelStore({ list: () => slowRead, setContext: async () => ({ ok: true, value: { revision: 2 } }) })
    const oldRead = isolated.refresh()
    await isolated.save('example', 131072)
    releaseRead({ ok: true, value: { revision: 1 } })
    await oldRead
    if (isolated.getSnapshot().value.revision !== 2) throw Error('Stale read overwrote save')
    const calls = []
    let active = false
    const serial = plugin.createModelStore({ list: async () => ({ ok: true, value: {} }), setContext: async (id, value) => {
      if (active) throw Error('Overlapping saves')
      active = true; await Promise.resolve(); calls.push(value); active = false
      return { ok: true, value: { revision: value } }
    } })
    await Promise.all([serial.save('example', 1), serial.save('other', 2)])
    if (calls.join(',') !== '1,2' || serial.getSnapshot().value.revision !== 2) throw Error('Save ordering changed')
  })
  assert.deepEqual(errors, [])
  console.log('PASS: shared details/summary, safe adjustment/reset, missing limits, retry, language, narrow layout, account reset and async ordering')
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); await rm(fixture, { recursive: true, force: true }) }
