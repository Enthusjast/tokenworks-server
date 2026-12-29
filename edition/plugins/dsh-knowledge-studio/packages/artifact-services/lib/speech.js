import {spawn} from 'node:child_process'
import {mkdir, writeFile, readFile, appendFile, unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createMacOSSpeechProvider} from './speech-macos.js'
import {waveDuration} from './speech-wave.js'
export {waveDuration} from './speech-wave.js'

const MAX_LOG_BYTES=1024*1024

/** Application API v1. Providers receive the same request regardless of host. */
export class SpeechService {
  #providers = new Map()
  register(provider) {
    if (!provider?.id || typeof provider.voices !== 'function' || typeof provider.synthesize !== 'function') throw new Error('Speech provider requires id, voices and synthesize')
    if (this.#providers.has(provider.id)) throw new Error(`Duplicate speech provider: ${provider.id}`)
    this.#providers.set(provider.id, provider)
    return () => {if (this.#providers.get(provider.id) === provider) this.#providers.delete(provider.id)}
  }
  has(id) {return this.#providers.has(id)}
  async list() {
    return Promise.all([...this.#providers.values()].map(async p => {
      try {
        const voices = await p.voices()
        if (!Array.isArray(voices) || voices.some(v => !v.id || !v.title)) throw new Error('Invalid voice catalog')
        return {id:p.id, title:p.title || p.id, local:!!p.local, available:voices.length>0,
          voices:voices.map(({id,title,language}) => ({id,title,...(language?{language}:{})}))}
      } catch {return {id:p.id,title:p.title || p.id,local:!!p.local,available:false,voices:[],error:'无法读取音色目录'}}
    }))
  }
  async synthesize(request) {
    request.signal?.throwIfAborted()
    const provider = this.#providers.get(request.provider)
    if (!provider) throw new Error(`语音服务不可用：${request.provider}`)
    if (typeof request.text !== 'string' || !request.text.trim()) throw new Error('语音文本不能为空')
    const speed = Number(request.speed ?? 1)
    if (!Number.isFinite(speed) || speed<.25 || speed>4) throw new Error('语速必须在 0.25–4 之间')
    const voices = await provider.voices({signal:request.signal})
    request.signal?.throwIfAborted()
    const chinese=/[\u3400-\u9fff]/u.test(request.text)
    const voice = request.voice || (chinese?voices.find(item=>/^zh(?:-|$)/i.test(item.language||''))?.id:undefined) || voices[0]?.id
    if (!voices.some(v=>v.id===voice)) throw new Error(`音色不可用：${voice || request.provider}`)
    const result = await provider.synthesize({...request,voice,speed,format:request.format || 'wav'})
    request.signal?.throwIfAborted()
    if (!result || typeof result.path !== 'string') throw new Error('语音服务未返回音频文件')
    // The application contract is a real WAV file. Provider estimates do not
    // become subtitle timing, even when a vendor reports an estimated duration.
    const duration=waveDuration(await readFile(result.path))
    return {path:result.path,format:'wav',duration,provider:provider.id,voice,text:request.text}
  }
}

export function createSystemSpeechProvider() {
  if(process.platform==='darwin')return createMacOSSpeechProvider()
  const script=fileURLToPath(new URL('./speech.ps1',import.meta.url)).replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked')
  const VOICE_LIST_TIMEOUT_MS=15000
  let cache, cacheAt=0
  return {id:'system',title:'Windows 本地语音',local:true,
    async voices({signal}={}) {
      if(process.platform!=='win32')throw new Error('当前系统未配置本地语音提供方')
      signal?.throwIfAborted()
      if(!cache || Date.now()-cacheAt>=60000) {
        const command='& {\n'+await readFile(script,'utf8')+'\n} -ListVoices'
        cacheAt=Date.now()
        const pending=new Promise((resolve,reject)=>{
          const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true})
          let out='',err='',settled=false
          const finish=(fn,value)=>{if(settled)return;settled=true;clearTimeout(timer);fn(value)}
          const timer=setTimeout(()=>{try{child.kill()}catch{}finish(reject,new Error('读取系统语音列表超时'))},VOICE_LIST_TIMEOUT_MS)
          timer.unref?.()
          child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b)
          child.on('error',error=>finish(reject,error))
          child.on('close',code=>{if(code!==0)return finish(reject,new Error(err||`exit ${code}`));try{finish(resolve,JSON.parse(out.replace(/^\uFEFF/,'')))}catch(e){finish(reject,e)}})
        })
        cache=pending
        pending.catch(()=>{if(cache===pending)cache=null})
      }
      if(!signal)return await cache
      return await new Promise((resolve,reject)=>{
        const onAbort=()=>reject(signal.reason??new Error('aborted'))
        if(signal.aborted)return onAbort()
        signal.addEventListener('abort',onAbort,{once:true})
        cache.then(value=>{signal.removeEventListener('abort',onAbort);resolve(value)},error=>{signal.removeEventListener('abort',onAbort);reject(error)})
      })
    },
    async synthesize({text,voice,speed=1,directory,name,signal,format='wav'}) {
      if(format!=='wav')throw new Error('本地语音输出格式为 WAV')
      if(!/^[a-zA-Z0-9_-]+$/.test(name))throw new Error('Invalid speech job name')
      await mkdir(directory,{recursive:true})
      const input=join(directory,name+'.json'),path=join(directory,name+'.wav'),log=join(directory,'speech.log')
      let completed=false
      // 日志按顺序写，返回前写完；最多 1 MB（议题 74）。写不进去不影响语音。
      let writing=Promise.resolve(),logged=0
      const record=data=>{
        if(logged>=MAX_LOG_BYTES)return
        logged+=data.length
        writing=writing.then(()=>appendFile(log,data)).catch(()=>{})
      }
      try {
        await writeFile(input,JSON.stringify({segments:[{text,voice}],speed}))
        const command='& {\n'+await readFile(script,'utf8')+'\n} -InputJson $env:TOKENWORKS_SPEECH_INPUT -OutputWave $env:TOKENWORKS_SPEECH_OUTPUT'
        await new Promise((resolve,reject)=>{
          const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{
            windowsHide:true,signal,env:{...process.env,TOKENWORKS_SPEECH_INPUT:input,TOKENWORKS_SPEECH_OUTPUT:path},
          })
          record(`${new Date().toISOString()} speech PID=${child.pid}\n`)
          let err='';child.stdout.on('data',record);child.stderr.on('data',b=>{if(err.length<16384)err+=b;record(b)})
          let failed
          child.on('error',error=>{failed=error})
          child.on('close',code=>failed?reject(failed):code===0?resolve():reject(new Error(`语音生成失败：${err.slice(0,600)||code}`)))
        })
        const duration=waveDuration(await readFile(path))
        completed=true
        return {path,format:'wav',duration}
      } finally {
        await writing
        await Promise.all([
          unlink(input).catch(()=>{}),
          ...(!completed?[unlink(path).catch(()=>{})]:[]),
        ])
      }
    },
  }
}
