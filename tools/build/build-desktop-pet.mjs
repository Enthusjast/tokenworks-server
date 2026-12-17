import {cpSync,existsSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {build} from 'tsdown'
import {readSkin} from '../../edition/plugins/dsh-desktop-pet/lib/skin-files.js'

/** Build the maintained settings client and copy validated, unmodified school artwork. */
export async function buildDesktopPet(root,destination,distribution){
  const source=join(root,'edition/plugins/dsh-desktop-pet')
  cpSync(join(source,'skins'),join(destination,'skins'),{recursive:true})
  for(const skin of distribution.petSkins){
    const target=join(destination,'skins',skin.id)
    if(existsSync(target))throw Error('School skin cannot replace a built-in skin: '+skin.id)
    const original=join(root,skin.source),manifest=await readSkin(original,{strict:true})
    if(manifest.id!==skin.id)throw Error('School skin ID mismatch: '+skin.id)
    cpSync(original,target,{recursive:true})
  }
  cpSync(join(source,'cordis.patch.yml'),join(destination,'cordis.patch.yml'))
  const external=name=>name==='react'||name.startsWith('react/')||name==='@deepseek-ai/dsh-client-ui-primitives'
  await build({config:false,entry:{client:join(source,'src/client.js')},outDir:join(destination,'lib'),format:'cjs',platform:'browser',target:'es2022',dts:false,sourcemap:false,clean:false,
    deps:{neverBundle:external,alwaysBundle:name=>!external(name)},
    outputOptions:{entryFileNames:'client.js',banner:'window.__ModuleLoader__.load({id:"@eduwork/dsh-desktop-pet",factory:(require)=>{',
      footer:'return module.exports;}});',intro:'var module={exports:{}};var exports=module.exports;'}})
  const output=join(destination,'lib/client.js')
  writeFileSync(output,readFileSync(output,'utf8').replace(/^[\t ]+$/gm,''))
}
