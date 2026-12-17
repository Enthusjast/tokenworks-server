// Launch the delivered AppImage, without extraction flags or a pre-existing profile.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {existsSync} from 'node:fs'
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

const [appImage,upstream,output]=process.argv.slice(2).map(value=>resolve(value))
const runtime=createRequire(join(upstream,'packages/experimental/browser-use-playwright-mcp/package.json'))
const playwright=createRequire(runtime.resolve('@playwright/mcp/package.json'))('playwright')
const home=await mkdtemp(join(tmpdir(),'tokenworks-appimage-launch-'))
await mkdir(output,{recursive:true})
const userData=join(home,'electron'),portFile=join(userData,'DevToolsActivePort')
// The release identity reads only the TOKENWORKS_* folders (a separate DSH install's DSH_HOME must not redirect it); development builds read DSH_*.
const env={...process.env,DSH_HOME:join(home,'harness'),DSH_DESKTOP_USER_DATA_DIR:userData,TOKENWORKS_HOME:join(home,'harness'),TOKENWORKS_USER_DATA_DIR:userData,TOKENWORKS_NIGHTLY_HOME:join(home,'harness'),TOKENWORKS_NIGHTLY_USER_DATA_DIR:userData}
delete env.ELECTRON_RUN_AS_NODE
delete env.APPIMAGE_EXTRACT_AND_RUN
const child=spawn(appImage,['--remote-debugging-port=0'],{env,detached:true,stdio:['ignore','pipe','pipe']})
const exited=once(child,'exit').catch(()=>{})
let log='',browser,page
child.stdout.on('data',data=>{log+=data})
child.stderr.on('data',data=>{log+=data})
try {
  const deadline=Date.now()+90000
  let port=''
  while(true) {
    assert.equal(child.exitCode,null,'AppImage exited before opening its desktop window')
    assert.equal(child.signalCode,null,'AppImage was terminated before opening its desktop window')
    assert.ok(Date.now()<deadline,'AppImage did not open its desktop window within 90 seconds')
    if(existsSync(portFile)) {
      const content=await readFile(portFile,'utf8').catch(()=>'')
      const match=content.match(/^(\d{1,5})\r?\n/)
      if(match&&Number(match[1])>0&&Number(match[1])<=65535) { port=match[1]; break }
    }
    await delay(100)
  }
  browser=await playwright.chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  const context=browser.contexts()[0]
  page=context.pages()[0]??await context.waitForEvent('page',{timeout:30000})
  await page.getByRole('button',{name:/^(登录中国科大统一身份认证|Sign in with USTC Unified Identity)$/}).click({trial:true,timeout:90000})
  console.log('AppImage direct launch reached the real school sign-in window with an isolated profile.')
} finally {
  try { await page?.screenshot({path:join(output,'appimage-school-login.png')}) } catch {}
  try { await browser?.close() } catch {}
  if(child.pid&&child.exitCode===null&&child.signalCode===null) {
    try { process.kill(-child.pid,'SIGTERM') } catch {}
    const settled=await Promise.race([exited.then(()=>true),delay(10000,undefined,{ref:false}).then(()=>false)])
    if(!settled&&child.exitCode===null&&child.signalCode===null) {
      try { process.kill(-child.pid,'SIGKILL') } catch {}
      await Promise.race([exited,delay(5000,undefined,{ref:false})])
    }
  }
  await writeFile(join(output,'appimage-launch.log'),log.replace(/([?&]token=)[^\s"']+/g,'$1[REDACTED]')).catch(()=>{})
  await rm(home,{recursive:true,force:true}).catch(()=>{})
}
