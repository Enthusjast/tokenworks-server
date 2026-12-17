import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {cpSync, mkdirSync, mkdtempSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {homedir} from 'node:os'

if(process.env.INSPECT_LINUX_APPIMAGE_VERSION) {
  const version=process.env.INSPECT_LINUX_APPIMAGE_VERSION
  assert.match(version,/^\d+\.\d+\.\d+-test\.\d{8}\.\d+\.\d+$/)
  const file=join(process.env.RELEASE_ARCHIVE||join(homedir(),'tokenworks-releases'),version,`TokenWorks-Dev-${version}-linux-x86_64-unsigned.AppImage`)
  const result=spawnSync('xvfb-run',['-a',process.execPath,'tools/probes/smoke-appimage-launch.mjs',file,'.local/dsh','.local/appimage-evidence'],{stdio:'inherit'})
  process.exit(result.status??1)
}

if (process.argv.includes('--child')) {
  const require = createRequire(resolve('.local/dsh/packages/attachment/attachment-local/package.json'))
  if (process.env.TOKENWORKS_SHARP_BINARY) {
    const sharpRequire = createRequire(require.resolve('sharp'))
    const path = join(dirname(sharpRequire.resolve('@img/sharp-linux-x64/sharp.node')), 'lib/sharp-linux-x64-0.35.5.node')
    const native = {exports:{}}
    process.dlopen(native, process.env.TOKENWORKS_SHARP_BINARY)
    sharpRequire.cache[path] = native
  }
  const sharp = require('sharp')
  const pixel = Buffer.from([17,103,231])
  const png = await sharp(pixel, {raw:{width:1,height:1,channels:3}}).png().toBuffer()
  assert.deepEqual(await sharp(png).raw().toBuffer(), pixel)
  for (const format of ['jpeg','webp']) {
    const bytes = await sharp(png).resize(16,16).toFormat(format).toBuffer()
    assert.equal((await sharp(bytes).metadata()).width, 16)
  }
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="10"><rect width="12" height="10" fill="red"/></svg>')
  assert.equal((await sharp(await sharp(svg).png().toBuffer()).metadata()).width, 12)
  console.log('PNG, JPEG, WebP and SVG conversion passed')
} else {
  const electron = resolve('.local/dsh/apps/desktop/.desktop-build/targets/linux-x64/electron/electron')
  const require = createRequire(resolve('.local/dsh/packages/attachment/attachment-local/package.json'))
  const sr = createRequire(require.resolve('sharp'))
  const source = dirname(sr.resolve('@img/sharp-linux-x64/sharp.node'))
  const root = mkdtempSync(resolve('.local/sharp-review-'))
  mkdirSync(join(root,'node_modules/@img'),{recursive:true})
  for(const name of ['sharp-linux-x64','sharp-libvips-linux-x64']) {
    cpSync(join(source,'..',name),join(root,'node_modules/@img',name),{recursive:true,dereference:true})
  }
  const python = resolve('.local/dsh/apps/desktop/.desktop-build/targets/linux-x64/runtime/primary-runtime/dependencies/python/bin/python3')
  const patch = spawnSync(python, ['tools/build/patch-linux-sharp.py',root], {stdio:'inherit'})
  assert.equal(patch.status,0)
  for (const mode of ['original','isolated']) {
    const child = spawnSync(electron, [import.meta.filename, '--child'], {
      env:{...process.env,ELECTRON_RUN_AS_NODE:'1',...(mode==='isolated' ? {TOKENWORKS_SHARP_BINARY:join(root,'node_modules/@img/sharp-linux-x64/lib/sharp-linux-x64-0.35.5.node')}: {})}, encoding:'utf8', timeout:30000,
    })
    console.log(JSON.stringify({mode,status:child.status,signal:child.signal,stdout:child.stdout,stderr:child.stderr}))
    if (mode==='isolated') assert.equal(child.status, 0)
  }
}
