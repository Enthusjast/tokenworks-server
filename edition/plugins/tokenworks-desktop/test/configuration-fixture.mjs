import {generateKeyPairSync,sign} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ConfigurationUpdates} from '../lib/configuration-updates.js'
import {digest} from '../lib/content-update-protocol.mjs'

export async function fixture(t) {
  const home=await mkdtemp(join(tmpdir(),'tokenworks-update-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const keys=generateKeyPairSync('ed25519'),responses=new Map(),requests=[]
  const publisher={contentUpdates:{publisher:'synthetic-campus',baseURL:'https://updates.example/content',
    publicKey:keys.publicKey.export({type:'spki',format:'pem'}),configuration:true,skills:false}}
  const environment={version:'0.2.108',dshVersion:'0.2.2-alpha.3',capabilities:['package:@eduwork/dsh-oidc']}
  const options={home,publisher,environment,fetchImpl:async url=>{
    requests.push(url);return new Response(responses.get(url)??'',{status:responses.has(url)?200:404})
  }}
  const release=(revision,{channel='stable',configurationRevision=revision,configuration={organizations:[{id:'campus',oidc:{clientId:'SYNTHETIC-ID-'+revision}}]},requires={minClient:'0.2.0',capabilities:[]},manifestChanges={}}={})=>{
    const bytes=Buffer.from(JSON.stringify({schemaVersion:1,configuration}))
    const manifest={schemaVersion:1,publisher:'synthetic-campus',channel,revision,requires,components:{configuration:configurationRevision},
      bundle:{url:`https://updates.example/content/bundles/${revision}.json`,bytes:bytes.length,sha256:digest(bytes)},...manifestChanges}
    const payload=Buffer.from(JSON.stringify(manifest)),envelope={schemaVersion:1,payload:payload.toString('base64url'),signature:sign(null,payload,keys.privateKey).toString('base64url')}
    responses.set(`https://updates.example/content/${channel}/latest.json`,JSON.stringify(envelope));responses.set(manifest.bundle.url,bytes)
    return {envelope,manifest,bytes,document:{manifest:envelope,bundle:bytes.toString('base64')},offline:Buffer.from(JSON.stringify({schemaVersion:1,manifest:envelope,bundle:bytes.toString('base64')}))}
  }
  const open=()=>new ConfigurationUpdates(options).init()
  const activate=async manager=>{await manager.prepare();await manager.ready()}
  return {home,options,open,activate,release,responses,requests}
}
