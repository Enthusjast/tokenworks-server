import {createRequire} from 'node:module'
import {existsSync} from 'node:fs'
import {dirname,join,isAbsolute,relative} from 'node:path'
import {realpath,readFile,stat} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {defaultMusicRoot} from './music.js'
import {bundledBrowser, canPrepareBrowser, ensureMediaBrowser, findMediaBrowser} from './media-browser.js'
export {bundledBrowser, ensureMediaBrowser, findMediaBrowser, canPrepareBrowser}
const packageRoot=dirname(dirname(fileURLToPath(import.meta.url).replace(/([\\/])app\.asar(?=[\\/])/u,'$1app.asar.unpacked')))

/** Resolve dependencies without preparing a browser (e.g. for FFmpeg posters). */
async function resolveMediaDependencies({bgmRoot=defaultMusicRoot,signal,environment=process.env}={}) {
  signal?.throwIfAborted()
  const configured=environment.DSH_MEDIA_NODE_ENV || environment.ECNU_AGENT_NODE_ENV
  const browserPath=environment.DSH_MEDIA_BROWSER || environment.ECNU_AGENT_REMOTION_BROWSER
  // An edition install owns and validates the same locked media modules whether
  // the browser came in the installer or is prepared later.
  if(configured || existsSync(join(packageRoot,'node_modules/remotion/package.json'))) {
    if(configured && (!browserPath || !isAbsolute(configured)) || browserPath && !isAbsolute(browserPath))throw new Error('Managed media runtime requires absolute environment and browser paths')
    const nodeEnv=await realpath(configured || packageRoot)
    const browserExecutable=browserPath ? await realpath(browserPath) : undefined
    if(browserExecutable && !(await stat(browserExecutable)).isFile())throw new Error('Managed media browser is unavailable')
    const nodeModules=await realpath(join(nodeEnv,'node_modules'))
    const rel=relative(nodeEnv,nodeModules)
    if(isAbsolute(rel)||rel==='..'||rel.startsWith('..\\')||rel.startsWith('../'))throw new Error('Managed media modules escape the runtime')
    const managedRequire=createRequire(join(nodeEnv,'package.json'))
    const expected={'remotion':'4.0.520','@remotion/bundler':'4.0.520','@remotion/renderer':'4.0.520','@remotion/media':'4.0.520','@remotion/captions':'4.0.520','mediabunny':'1.55.5','react':'18.3.1','react-dom':'18.3.1'}
    for(const [name,version] of Object.entries(expected)) {
      const manifest=JSON.parse(await readFile(join(nodeModules,name,'package.json'),'utf8'))
      if(manifest.version!==version)throw new Error(`Managed media version mismatch: ${name}@${manifest.version}; expected ${version}`)
    }
    signal?.throwIfAborted()
    return {managedRequire,nodeModules,nodeEnv,browserExecutable,bgmRoot,signal}
  }
  const managedRequire=createRequire(fileURLToPath(import.meta.url).replace(/([\\/])app\.asar(?=[\\/])/u,'$1app.asar.unpacked'))
  const nodeModules=dirname(dirname(managedRequire.resolve('remotion/package.json')))
  return {managedRequire,nodeModules,nodeEnv:dirname(nodeModules),bgmRoot,signal}
}

/** A deployment can inject its pinned runtime. No project code chooses modules. */
export async function createMediaRuntime(options={}) {
  const runtime=await resolveMediaDependencies(options)
  const environment=options.environment??process.env
  runtime.browserExecutable??=await ensureMediaBrowser(options)
  if(!environment.DSH_MEDIA_BROWSER&&!environment.ECNU_AGENT_REMOTION_BROWSER&&canPrepareBrowser(options)) {
    runtime.fallbackBrowser=()=>ensureMediaBrowser({...options,pinnedOnly:true})
  }
  runtime.signal?.throwIfAborted()
  return runtime
}

/** Use FFmpeg from the same dependency owner as rendering, without a download. */
export async function getMediaFFmpegPath({runtime,...options}={}) {
  const dependencies=runtime || await resolveMediaDependencies(options)
  dependencies.signal?.throwIfAborted()
  const {RenderInternals}=dependencies.managedRequire('@remotion/renderer')
  return RenderInternals.getExecutablePath({type:'ffmpeg',indent:false,logLevel:'error',binariesDirectory:null})
}

/**
 * Remotion's macOS FFmpeg loads its libav*.dylib by leaf name from its own folder, as Remotion's own calls arrange.
 * Hardened-runtime signing ignores DYLD_* variables, so the signed build rewrites those install names instead (tools/build/sign-campus-macos.mjs).
 * @returns {NodeJS.ProcessEnv|undefined} Environment for running the executable; undefined keeps the inherited one.
 */
export function executableEnvironment(executable) {
  return process.platform==='darwin'?{...process.env,DYLD_LIBRARY_PATH:dirname(executable)}:undefined
}

/** Readiness is read-only: capability discovery must never download a browser. */
export async function inspectMediaRuntime(options={}) {
  try {
    const runtime=await resolveMediaDependencies(options)
    if(!runtime.browserExecutable&&!findMediaBrowser(options)&&!canPrepareBrowser(options))return {available:false,reason:'本机媒体渲染浏览器尚未配置，请准备媒体组件。'}
    const ffmpeg=await getMediaFFmpegPath({runtime})
    if(!(await stat(ffmpeg)).isFile())return {available:false,reason:'本机 FFmpeg 尚未准备好。'}
    return {available:true}
  } catch(error) {
    options.signal?.throwIfAborted()
    return {available:false,reason:'本机媒体组件缺失或版本不匹配，请检查运行时配置。'}
  }
}
