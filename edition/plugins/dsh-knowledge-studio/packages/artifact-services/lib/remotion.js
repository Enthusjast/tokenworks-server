import {existsSync,lstatSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {ensureMediaBrowser} from './media-browser.js'

function removeTempBundleDir(serveUrl) {
  if (typeof serveUrl !== 'string' || serveUrl.trim() === '' || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(serveUrl)) return
  try {
    const tmpRoot = realpathSync(tmpdir())
    const bundleDir = path.resolve(serveUrl)
    if (!existsSync(bundleDir)) return
    const info = lstatSync(bundleDir)
    if (!info.isDirectory()) return
    const realBundle = realpathSync(bundleDir)
    const rel = path.relative(tmpRoot, realBundle)
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return
    rmSync(realBundle, {recursive: true, force: true})
  } catch {
    // Best-effort cleanup of the Remotion bundler temp directory.
  }
}

/** Shared rendering backend for structured templates and editable projects. */
export async function prepareComposition({entryPoint, outDir, publicDir, inputProps, id, runtime, enableCaching=true, onProgress=()=>{}}) {
  const bundler=runtime?.managedRequire ? runtime.managedRequire('@remotion/bundler') : await import('@remotion/bundler')
  const renderer=runtime?.managedRequire ? runtime.managedRequire('@remotion/renderer') : await import('@remotion/renderer')
  const serveUrl=await bundler.bundle({entryPoint,enableCaching,...(outDir?{outDir}:{}),...(publicDir?{publicDir}:{}),onProgress:percent=>onProgress('bundle',percent),
    ...(runtime?.nodeModules?{webpackOverride:configuration=>({...configuration,
      resolve:{...configuration.resolve,modules:[runtime.nodeModules],symlinks:false},
      resolveLoader:{...configuration.resolveLoader,modules:[runtime.nodeModules],symlinks:false}})}:{})})
  try {
    let browserExecutable=runtime?.browserExecutable || await ensureMediaBrowser({signal:runtime?.signal})
    const select=()=>renderer.selectComposition({serveUrl,id,inputProps,browserExecutable})
    let composition
    try { composition=await select() }
    catch(error) {
      // A system browser can be installed yet incompatible with Remotion. Retry
      // only a browser startup failure, never a composition or user-code error.
      runtime?.signal?.throwIfAborted()
      if(!runtime?.fallbackBrowser || !/failed to launch (?:the )?browser|browser executable.*not found|chrome.*headless mode has been removed/i.test(error.message))throw error
      const fallback=await runtime.fallbackBrowser()
      if(fallback===browserExecutable)throw error
      browserExecutable=fallback
      composition=await select()
    }
    return {renderer,serveUrl,composition,inputProps,browserExecutable}
  } catch (error) {
    if (!outDir) removeTempBundleDir(serveUrl)
    throw error
  }
}

export {removeTempBundleDir}

export async function renderComposition(prepared,{output,format='mp4',signal,onProgress=()=>{},concurrency=2}) {
  signal?.throwIfAborted()
  const {renderer,...options}=prepared
  const {cancelSignal,cancel}=renderer.makeCancelSignal()
  const abort=()=>cancel();signal?.addEventListener('abort',abort,{once:true})
  try {
    if(signal?.aborted)cancel()
    await renderer.renderMedia({...options,outputLocation:output,codec:format==='wav'?'wav':'h264',
      ...(format==='mp4'?{audioCodec:'aac'}:{}),concurrency,cancelSignal,onProgress:({progress})=>onProgress('render',progress*100)})
  } finally {signal?.removeEventListener('abort',abort)}
}

export async function renderFrame(prepared,{output,frame}) {
  const {renderer,...options}=prepared
  await renderer.renderStill({...options,output,frame,imageFormat:'png'})
}
