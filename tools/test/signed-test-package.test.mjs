import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

test('test signing is rejected before reading a build record or accessing a certificate',()=>{
  const legacy=spawnSync(process.execPath,[fileURLToPath(new URL('../../ci/package-signed-test.mjs',import.meta.url))],{encoding:'utf8'})
  assert.notEqual(legacy.status,0)
  assert.match(legacy.stderr,/certificates are production-only/)
  const script=fileURLToPath(new URL('../../ci/build-official-test.ps1',import.meta.url))
  for(const args of [['-Sign'],[]]){
    const result=spawnSync('pwsh',['-NoProfile','-File',script,'-Output','unused-test-output',...args],{
      encoding:'utf8',windowsHide:true,env:{...process.env,CODESIGN:args.length?'0':'1'},
    })
    assert.notEqual(result.status,0)
    assert.match(result.stderr,/certificates are production-only/)
  }
})
