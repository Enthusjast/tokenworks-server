import {spawn} from 'node:child_process'
import {open,realpath,stat,writeFile} from 'node:fs/promises'
import {isAbsolute,join} from 'node:path'
import {executableEnvironment} from './runtime.js'

export async function localFile(path) {
  if(!path||!isAbsolute(path))throw new Error('Configure an absolute local transcription runtime/model path')
  const resolved=await realpath(path)
  if(!(await stat(resolved)).isFile())throw new Error('Local transcription component is unavailable')
  return resolved
}

const KILL_AFTER_MS=1000

/** Join the process on cancellation before releasing logs or returning to the caller. */
export async function run(executable,args,directory,stage,signal) {
  signal?.throwIfAborted()
  const out=await open(join(directory,stage+'.stdout.log'),'wx')
  let err
  try {
    err=await open(join(directory,stage+'.stderr.log'),'wx')
    const startedAt=new Date().toISOString()
    let pid,exitCode,startReceipt,killTimer
    try {await new Promise((resolve,reject)=>{
      const child=spawn(executable,args,{cwd:directory,env:executableEnvironment(executable),windowsHide:true,shell:false,signal,stdio:['ignore',out.fd,err.fd]})
      pid=child.pid
      startReceipt=writeFile(join(directory,stage+'.process.json'),JSON.stringify({pid,startedAt,status:'running'}))
      startReceipt.catch(()=>{})
      // spawn 的 signal 只发 SIGTERM。进程不理会时强制结束，否则会一直等下去（议题 73）。
      const stop=()=>{killTimer??=setTimeout(()=>child.kill('SIGKILL'),KILL_AFTER_MS)}
      signal?.addEventListener('abort',stop,{once:true})
      if(signal?.aborted)stop()
      let failed
      child.once('error',error=>{failed=error})
      child.once('close',code=>{
        exitCode=code;clearTimeout(killTimer);signal?.removeEventListener('abort',stop)
        if(signal?.aborted)reject(signal.reason)
        else if(failed||code!==0)reject(new Error(`Local transcription ${stage} failed; inspect the job logs`))
        else resolve()
      })
    })} finally {await startReceipt;await writeFile(join(directory,stage+'.process.json'),JSON.stringify({pid,startedAt,finishedAt:new Date().toISOString(),exitCode,cancelled:Boolean(signal?.aborted)}))}
  } finally {await out.close();await err?.close()}
}
