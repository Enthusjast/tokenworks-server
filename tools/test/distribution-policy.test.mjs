import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {initProfile,readProfilePatches,composeEntries,PROFILE_PATCH_FILENAME} from '@deepseek-ai/dsh-app-boot'

test('all distribution opt-outs override saved preferences at startup and reload',t=>{
  const home=mkdtempSync(join(tmpdir(),'tokenworks-policy-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const ids=['session-telemetry-otel','session-log-deepseek','plugin-package-inventory-deepseek',
    'desktop-product-telemetry','product-analytics','ui-message-feedback','message-feedback','command-feedback',
    'ui-settings-session-log','deepseek-account','account-controller','ui-settings-account','ui-account-notifications','eduwork-native-reveal','web-search-deepseek','skill-office','ui-brand-official',
    // DSH 0.3 additions (owner 12-13): no DeepSeek remote config, account import, official recommendations, connectors or device pairing.
    'remote-config','deepseek-chat-import','plugin-recommendations','client-ui-plugin-recommendations','upstream-skills','mcp-account','cli-account','ui-connector-account','client-ui-connectors','device-hub','ui-device-info','remote-connection',
    // Voice input recognizes locally only; agent-created interface plugins are not offered.
    'speech-to-text-deepseek','creation-recommendations','client-ui-creation-recommendations']
  // DSH 0.3: the profile context reads overlays from files (overlayPaths); the desktop Host passes
  // distribution-policy.json as one of them (apps/desktop-host patchFiles → overlayPaths).
  const policyPath=fileURLToPath(new URL('../../edition/desktop/distribution-policy.json',import.meta.url))
  assert.ok(Array.isArray(JSON.parse(readFileSync(policyPath,'utf8'))))
  const bundle=join(home,'node_modules/policy-fixture')
  mkdirSync(bundle,{recursive:true})
  writeFileSync(join(bundle,'package.json'),JSON.stringify({name:'policy-fixture',version:'1.0.0',dsh:{bundle:{patch:'./patch.json'}}}))
  writeFileSync(join(bundle,'patch.json'),JSON.stringify([{insert:ids.map(id=>({id,name:'fixture-'+id}))}]))
  const dir=join(home,'profiles/test')
  initProfile(dir,['policy-fixture'])
  const patchPath=join(dir,PROFILE_PATCH_FILENAME)
  const context={name:'test',dir,patchPath,installAnchor:join(home,'package.json'),home,cwd:home,
    startedBundles:['policy-fixture'],overlayPaths:[policyPath],telemetryDisabledEnv:'1'}
  for(const phase of ['startup','reload']){
    const enabled=ids.map(id=>({id,disabled:false}))
    writeFileSync(patchPath,JSON.stringify(enabled))
    writeFileSync(join(home,PROFILE_PATCH_FILENAME),JSON.stringify(enabled))
    const entries=composeEntries([readProfilePatches('test',context)])
    for(const id of ids)assert.equal(entries.find(entry=>entry.id===id)?.disabled,true,phase+': '+id)
  }
})
