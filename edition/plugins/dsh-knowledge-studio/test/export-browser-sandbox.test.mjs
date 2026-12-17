import test from 'node:test'
import assert from 'node:assert/strict'
import {launchExportBrowser} from '../lib/studio-export.js'

const fake=failures=>{const calls=[];return {calls,launch:async options=>{calls.push(options);const failure=failures.shift();if(failure)throw failure;return 'browser'}}}

test('the export browser starts with the Chromium sandbox and only Linux may fall back',async()=>{
  for(const platform of ['win32','darwin','linux']) {
    const chromium=fake([])
    assert.equal(await launchExportBrowser(chromium,'/chrome',{platform}),'browser')
    assert.deepEqual(chromium.calls,[{executablePath:'/chrome',headless:true,chromiumSandbox:true}])
  }
  for(const platform of ['win32','darwin']) {
    const chromium=fake([new Error('No usable sandbox!')])
    await assert.rejects(launchExportBrowser(chromium,'/chrome',{platform,warn:()=>assert.fail('no warning expected')}),/No usable sandbox/)
    assert.equal(chromium.calls.length,1)
  }
  const warnings=[],linux=fake([new Error('FATAL:zygote_host_impl_linux.cc No usable sandbox!\nmore')])
  assert.equal(await launchExportBrowser(linux,'/chrome',{platform:'linux',warn:line=>warnings.push(line)}),'browser')
  assert.deepEqual(linux.calls.map(options=>options.chromiumSandbox),[true,false])
  assert.equal(warnings.length,1)
  const unrelated=fake([new Error('executable does not exist')])
  await assert.rejects(launchExportBrowser(unrelated,'/chrome',{platform:'linux',warn:()=>{}}),/does not exist/)
  assert.equal(unrelated.calls.length,1)
})
