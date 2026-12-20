import {createServer} from 'node:http'
import {randomBytes,timingSafeEqual} from 'node:crypto'
import {validatePetRequest} from './desktop-pet-core.mjs'
import {validateAttentionRequest,ATTENTION_MAX_BYTES} from './task-notifications.mjs'
import {validateSecureData} from './secure-storage.mjs'
import {validateConfirmRequest} from './native-confirm.mjs'

/** Process-private transport for the existing pet and notification protocols. */
export async function startPetBridge({pet,attention,configuration,directory,openLogin,secureStorage,confirm,connector,log}) {
  const token=randomBytes(32).toString('hex'),credential=Buffer.from('Bearer '+token)
  const emptyRequest=body=>{
    if(body===null||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==0)throw Error('Empty picker request required')
    return body
  }
  // 凭据包只会经本机私有 bridge 转发：种类固定、包本身是对象，且序列化后不得超过 Runtime 的凭据上限。
  const migrateRequest=body=>{
    if(body===null||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==2||body.kind!=='oidc'
      ||body.bundle===null||typeof body.bundle!=='object'||Array.isArray(body.bundle))throw Error('Credential migration request required')
    if(Buffer.byteLength(JSON.stringify(body.bundle),'utf8')>65536)throw Error('Credential bundle too large')
    return {kind:'oidc',bundle:body.bundle}
  }
  const server=createServer(async (request,response)=>{
    const reply=(status,value)=>{response.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});response.end(JSON.stringify(value))}
    const supplied=Buffer.from(request.headers.authorization??'')
    if(request.headers.origin!==undefined||supplied.length!==credential.length||!timingSafeEqual(supplied,credential)){reply(403,{error:'forbidden'});return}
    const route=request.url==='/v1/extensions/pet'?{validate:validatePetRequest,handle:pet,limit:4096}
      :request.url==='/v1/extensions/attention'?{validate:validateAttentionRequest,handle:attention,limit:ATTENTION_MAX_BYTES}
      :request.url==='/v1/configuration/pick'?{validate:emptyRequest,handle:configuration,limit:32}
      :request.url==='/v1/directory/pick'&&directory?{validate:emptyRequest,handle:directory,limit:32}
      :request.url==='/v1/login/open'?{validate:body=>{
        if(body===null||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==1||typeof body.url!=='string')throw Error('Login URL required')
        const url=new URL(body.url)
        if(url.protocol!=='https:'||url.username||url.password)throw Error('HTTPS login URL required')
        return {url:url.href}
      },handle:openLogin,limit:32768}
      // 手机远程的包装密钥（tokenworks-remote，MOBILE-BRIDGE.md §9.2）：Electron safeStorage。
      :request.url==='/v1/secure-storage/status'&&secureStorage?{validate:emptyRequest,handle:()=>secureStorage.status(),limit:32}
      :request.url==='/v1/secure-storage/encrypt'&&secureStorage?{validate:validateSecureData,handle:body=>secureStorage.encrypt(body),limit:8192}
      :request.url==='/v1/secure-storage/decrypt'&&secureStorage?{validate:validateSecureData,handle:body=>secureStorage.decrypt(body),limit:8192}
      // 手机远程里扩大权限的动作：系统原生确认框（GATEWAY-SESSION-SECRET.md 选项 c）。
      :request.url==='/v1/confirm'&&confirm?{validate:validateConfirmRequest,handle:body=>confirm.confirm(body),limit:8192}
      // 无头 Runtime 的连接器：状态只读；迁移只转发凭据包，结果由连接器给出。
      :request.url==='/v1/connector/status'&&connector?{validate:emptyRequest,handle:()=>connector.status(),limit:32}
      :request.url==='/v1/connector/migrate'&&connector?{validate:migrateRequest,handle:body=>connector.migrate(body.kind,body.bundle),limit:65536}:null
    if(!route){reply(404,{error:'not found'});return}
    if(request.method!=='POST'){response.setHeader('allow','POST');reply(405,{error:'method not allowed'});return}
    if(request.headers['content-type']?.split(';',1)[0]!=='application/json'){reply(415,{error:'JSON required'});return}
    const chunks=[];let bytes=0,body
    try {
      for await(const chunk of request){bytes+=chunk.length;if(bytes>route.limit){reply(413,{error:'request too large'});return}chunks.push(chunk)}
      body=route.validate(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    } catch(error){if(!response.destroyed)reply(400,{error:'invalid request'});return}
    try{reply(200,await route.handle(body))}
    catch(error){log(error);if(!response.destroyed)reply(500,{error:'desktop operation failed'})}
  })
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve()})})
  const baseURL='http://127.0.0.1:'+server.address().port
  return {baseURL,token,close:()=>new Promise((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections()})}
}
