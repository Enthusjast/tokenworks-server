import {readFile,mkdir,rm,lstat,open,readdir} from 'node:fs/promises'
import {join,dirname} from 'node:path'
import {writeFileAtomic} from './atomic-write.mjs'
import {contentUpdateSource,verifiedManifest,validateBundle,historicalConfiguration,incompatible,fetchContent,digest,checkConfigurationTargets,manifestExpired} from './content-update-protocol.mjs'

const reference = value => typeof value === 'string' && /^[1-9]\d*-[a-f0-9]{64}$/.test(value)
const nullableReference = value => value === null || reference(value)
const ioCodes = new Set(['EACCES','EPERM','EBUSY','EROFS','ENOSPC','EDQUOT','EIO','EMFILE','ENFILE'])
const empty = policy => ({schemaVersion:1,policy,current:null,pending:null,trial:null,highest:0,highestKey:null,rejected:[]})
export class ContentUpdateError extends Error {
  constructor(code) { super(`School configuration update: ${code}`); this.code = code }
}
const fail = code => { throw new ContentUpdateError(code) }
const offlineLimit=24*1024*1024

async function selectedFile(path,signal) {
  let handle
  try {
    const entry=await lstat(path)
    if(!entry.isFile()||entry.isSymbolicLink()||entry.size>offlineLimit)fail('invalid-file')
    handle=await open(path,'r')
    if(!(await handle.stat()).isFile())fail('invalid-file')
    // Bound reads even if the selected external file grows after stat().
    const bytes=Buffer.alloc(offlineLimit+1);let size=0
    while(size<=offlineLimit) {
      signal.throwIfAborted()
      const result=await handle.read(bytes,size,Math.min(65536,bytes.length-size),null)
      if(result.bytesRead===0)return bytes.subarray(0,size)
      size+=result.bytesRead
    }
    fail('invalid-file')
  } catch(error) {if(error.code==='ENOENT'||error.code==='EISDIR')fail('invalid-file');throw error}
  finally {await handle?.close()}
}

async function noLink(path) {
  try { if ((await lstat(path)).isSymbolicLink()) fail('unsafe-cache') }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}
async function jsonFile(path,limit) {
  await noLink(path)
  const info = await lstat(path)
  if (!info.isFile() || info.size > limit) fail('invalid-cache')
  const bytes = await readFile(path)
  if (bytes.length > limit) fail('invalid-cache')
  try { return JSON.parse(bytes.toString('utf8')) }
  catch { fail('invalid-cache') }
}
// Same-directory replacement retains the previous receipt if writing fails.
async function atomic(path,value) {
  await noLink(path)
  await writeFileAtomic(path,JSON.stringify(value)+'\n')
}
function failureCode(error) {
  if (error instanceof ContentUpdateError) return error.code
  if (error.code === 'ENOENT') return 'missing-cache'
  if (error.code === 'NATIVE_CONFIGURATION_PICKER') return 'picker-unavailable'
  if (ioCodes.has(error.code)) return 'storage'
  if (error.name === 'TimeoutError') return 'timeout'
  if (error.name === 'AbortError') return 'cancelled'
  if (error instanceof TypeError && error.message === 'fetch failed') return 'network'
  throw error
}

/** Host-only configuration transactions. Signed bytes never appear in snapshot().
 * The school publisher disables online skill replacement; its ordinary skill
 * providers and user preferences are not written by configuration updates.
 * Call prepare() before starting configuration consumers and ready() only after
 * their startup succeeds. An unconfirmed trial restores the previous receipt.
 */
export class ConfigurationUpdates {
  constructor({home,publisher,environment,policy='stable',fetchImpl=fetch}) {
    this.source = contentUpdateSource(publisher.contentUpdates)
    if (!this.source?.configuration || this.source.skills) fail('unsupported-source')
    if (!['stable','development'].includes(policy)) fail('invalid-channel')
    this.home=home;this.environment=environment;this.policy=policy;this.fetchImpl=fetchImpl
    const scope=digest(JSON.stringify([this.source.publisher,this.source.baseURL,this.source.publicKey]))
    this.parent=join(home,'tokenworks');this.root=join(this.parent,'configuration-updates',scope)
    this.statePath=join(this.root,'state.json');this.state=empty(policy);this.offer=null;this.selected=null
    this.view={state:'idle',issue:null,lastImport:null,revision:0,availableRevision:0,downloadedBytes:0,totalBytes:0}
    this.operation=null;this.abort=null;this.closed=false
  }
  async save(next) { await atomic(this.statePath,next);this.state=next }
  async init() {
    // The data home may itself be a link: moving it to another drive with a junction is the user's own
    // choice. Only the directories this module creates inside it must be real.
    await mkdir(this.home,{recursive:true,mode:0o700})
    for (const path of [this.parent,dirname(this.root),this.root]) {
      await noLink(path);await mkdir(path,{recursive:true,mode:0o700})
    }
    let saved
    try { saved=await jsonFile(this.statePath,65536) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    if (saved !== undefined) {
      if (saved?.schemaVersion !== 1 || Object.keys(saved).some(key=>!Object.keys(empty()).includes(key)) ||
        saved.policy !== undefined && !['stable','development'].includes(saved.policy) ||
        !['current','pending','trial','highestKey'].every(key=>nullableReference(saved[key])) ||
        !Number.isSafeInteger(saved.highest) || saved.highest < 0 ||
        (saved.highest === 0 ? saved.highestKey !== null : !reference(saved.highestKey) || Number(saved.highestKey.split('-')[0]) !== saved.highest) ||
        !Array.isArray(saved.rejected) || saved.rejected.length > 100 || !saved.rejected.every(reference) ||
        saved.trial !== null && saved.trial !== saved.pending ||
        [saved.current,saved.pending,...saved.rejected].some(key=>key !== null && Number(key.split('-')[0]) > saved.highest)) fail('invalid-state')
      // Journals from the preceding migration build predate saved channel choice.
      this.state={...saved,policy:saved.policy??this.policy};this.policy=this.state.policy
    }
    if (this.state.trial !== null) {
      if (this.state.current === null) {
        // A first installation has no working configuration to restore.
        await this.save({...this.state,trial:null})
        this.view.issue='first-start-incomplete'
      } else {
        await this.save({...this.state,pending:null,trial:null,
          rejected:[...new Set([...this.state.rejected,this.state.trial])].slice(-100)})
        this.view.issue='rolled-back'
      }
    }
    this.view.state=this.state.pending === null ? 'current' : 'ready'
    return this
  }
  snapshot() { return {...this.view,policy:this.policy,hasConfiguration:this.state.current !== null,highestRevision:this.state.highest} }
  manifest(envelope,channel) {
    let manifest
    try { manifest=verifiedManifest(envelope,this.source,channel) }
    catch { fail('invalid-content') }
    if (incompatible(manifest.requires,this.environment)) fail('requires-software')
    return manifest
  }
  document(value,channel) {
    if (!value || typeof value.bundle !== 'string' || value.bundle.length > 24*1024*1024) fail('invalid-content')
    const manifest=this.manifest(value.manifest,channel),bytes=Buffer.from(value.bundle,'base64')
    if (bytes.toString('base64') !== value.bundle) fail('invalid-content')
    let bundle
    try { bundle=validateBundle(bytes,manifest,this.environment) }
    catch { fail('invalid-content') }
    if (!Array.isArray(bundle.configuration?.organizations)) fail('invalid-content')
    try { checkConfigurationTargets(bundle.configuration,this.source) }
    catch { fail('invalid-content') }
    return {manifest,configuration:bundle.configuration}
  }
  key(manifest) { return `${manifest.revision}-${manifest.bundle.sha256}` }
  async cached(key) {
    const document=await jsonFile(join(this.root,key+'.json'),24*1024*1024)
    const verified=this.document(document)
    if (this.key(verified.manifest) !== key) fail('invalid-cache')
    return verified
  }
  async cachedRevision(key) {
    const document=await jsonFile(join(this.root,key+'.json'),24*1024*1024)
    let manifest
    try { manifest=verifiedManifest(document.manifest,this.source) }
    catch { fail('invalid-cache') }
    if (this.key(manifest) !== key) fail('invalid-cache')
    return manifest.components.configuration
  }
  /** Adopt the preceding migration build's signed cache, without fetching or
   * touching credentials. Only used when the new journal does not yet exist.
   */
  async seed(file) {
    if (this.state.highest !== 0) return
    let document
    try { document=await jsonFile(file,24*1024*1024) }
    catch (error) {
      // An unreadable leftover carries no trustworthy floor and must not keep the school login from starting.
      if (error.code === 'ENOENT' || error instanceof ContentUpdateError) return
      throw error
    }
    // A preceding receipt may target an older runtime. Authenticate its bytes
    // and retain its revision floor; prepare() still enforces activation requirements.
    let manifest
    try {
      manifest=verifiedManifest(document.manifest,this.source)
      const bytes=Buffer.from(document.bundle,'base64')
      if(bytes.toString('base64')!==document.bundle)fail('invalid-cache')
      historicalConfiguration(bytes,manifest)
    } catch { return }
    const key=this.key(manifest)
    await atomic(join(this.root,key+'.json'),document)
    await this.save({...this.state,current:key,highest:manifest.revision,highestKey:key})
  }
  /** Returns deployment data only to the Host caller, never the UI status. */
  async prepare() {
    let selected=this.state.pending ?? this.state.current
    if (selected === null) return null
    let verified
    try { verified=await this.cached(selected) }
    catch (error) {
      if (this.state.pending === null || !(error instanceof ContentUpdateError || error.code === 'ENOENT')) throw error
      await this.save({...this.state,pending:null,trial:null,
        rejected:[...new Set([...this.state.rejected,selected])].slice(-100)})
      this.view.issue='invalid-pending'
      selected=this.state.current
      if (selected === null) throw error
      verified=await this.cached(selected)
    }
    if (this.state.pending && this.policy === 'stable' && verified.manifest.channel !== 'stable') {
      await this.save({...this.state,pending:null,trial:null})
      selected=this.state.current
      if (selected === null) { this.view.state='current';return null }
      verified=await this.cached(selected)
    }
    if (this.state.pending !== null) await this.save({...this.state,trial:this.state.pending})
    this.selected=selected;this.view.revision=verified.manifest.components.configuration
    this.view.state='current'
    return verified.configuration
  }
  async ready() {
    if (this.state.trial === null) return
    await this.save({...this.state,current:this.selected,pending:null,trial:null})
    this.view.state='current'
    await this.pruneObsoleteCache()
  }
  async pruneObsoleteCache() {
    const keep = new Set([this.state.current, this.state.pending, this.state.trial, this.state.highestKey].filter(Boolean).map(key => `${key}.json`))
    try {
      for (const name of await readdir(this.root)) {
        if (!name.endsWith('.json')) continue
        const stem = name.slice(0, -5)
        if (!reference(stem) || keep.has(name)) continue
        await rm(join(this.root, name), { force: true }).catch(() => {})
      }
    } catch { /* best-effort cleanup */ }
  }
  /** Local startup failures do not condemn a signed revision. */
  async postpone() { if (this.state.trial !== null) await this.save({...this.state,trial:null}) }
  async acceptRevision(manifest,retryFailed) {
    const key=this.key(manifest)
    if (manifest.revision < this.state.highest || manifest.revision === this.state.highest && key !== this.state.highestKey) fail('rollback')
    if (this.state.rejected.includes(key) && !retryFailed) fail('rejected')
    if (this.state.current !== null && key !== this.state.current) {
      if (manifest.components.configuration < await this.cachedRevision(this.state.current)) fail('rollback')
    }
  }
  async run(state,action) {
    if (this.closed) fail('closed')
    if (this.operation !== null) fail('busy')
    this.abort=new AbortController();this.view={...this.view,state,issue:null,lastImport:null}
    this.operation=(async()=>{
      try { await action() }
      catch (error) { this.view={...this.view,state:'error',issue:failureCode(error)} }
    })()
    try { await this.operation;return this.snapshot() }
    finally { this.operation=null;this.abort=null }
  }
  async fetch(url,limit,timeout,onProgress) {
    try { return await fetchContent(url,limit,{fetchImpl:this.fetchImpl,
      signal:AbortSignal.any([this.abort.signal,AbortSignal.timeout(timeout)]),onProgress}) }
    catch (error) {
      if (/^内容更新服务返回 \d+$|^内容下载超出大小限制$/.test(error.message)) fail('download')
      throw error
    }
  }
  async check({retryFailed=false}={}) {
    if (this.state.pending !== null) return this.snapshot()
    return this.run('checking',async()=>{
      const bytes=await this.fetch(`${this.source.baseURL}/${this.policy}/latest.json`,100000,20000)
      let envelope
      try { envelope=JSON.parse(bytes.toString('utf8')) } catch { fail('invalid-content') }
      const manifest=this.manifest(envelope,this.policy)
      // An expired manifest is not adopted online; the revision already running is kept (audit L1).
      if (this.key(manifest) !== this.state.current && manifestExpired(manifest)) fail('expired')
      await this.acceptRevision(manifest,retryFailed)
      this.offer={envelope,manifest,retryFailed}
      this.view={...this.view,state:this.key(manifest) === this.state.current && !retryFailed ? 'current':'available',
        availableRevision:manifest.revision,downloadedBytes:0,totalBytes:manifest.bundle.bytes}
    })
  }
  async stage(document,retryFailed) {
    const {manifest,configuration}=this.document(document,this.policy),key=this.key(manifest)
    await this.acceptRevision(manifest,retryFailed)
    this.abort.signal.throwIfAborted()
    if (key === this.state.current) {
      try { await this.cached(key) }
      catch (error) {
        if (!retryFailed || !(error instanceof ContentUpdateError || error.code==='ENOENT')) throw error
        this.abort.signal.throwIfAborted()
        await atomic(join(this.root,key+'.json'),document)
      }
      this.view.state='current'
      return
    }
    let sameComponent=false
    if (this.state.current !== null && manifest.components.configuration === await this.cachedRevision(this.state.current)) {
      const old=await jsonFile(join(this.root,this.state.current+'.json'),24*1024*1024)
      let previous
      try { previous=historicalConfiguration(Buffer.from(old.bundle,'base64'),verifiedManifest(old.manifest,this.source)) }
      catch { fail('invalid-cache') }
      if (digest(JSON.stringify(previous)) !== digest(JSON.stringify(configuration))) fail('component-reused')
      sameComponent=true
    }
    this.abort.signal.throwIfAborted()
    await atomic(join(this.root,key+'.json'),document)
    this.abort.signal.throwIfAborted()
    // Once journal replacement begins, disposal waits for its complete result.
    await this.save({...this.state,current:sameComponent?key:this.state.current,pending:sameComponent?null:key,highest:manifest.revision,highestKey:key,
      rejected:this.state.rejected.filter(value=>value !== key)})
    this.view={...this.view,state:sameComponent?'current':'ready',availableRevision:manifest.revision}
  }
  async download() {
    if (this.state.pending !== null || this.view.state !== 'available') fail('not-available')
    const {envelope,manifest,retryFailed}=this.offer
    return this.run('downloading',async()=>{
      const bytes=await this.fetch(manifest.bundle.url,manifest.bundle.bytes,60000,n=>{this.view.downloadedBytes=n})
      await this.stage({manifest:envelope,bundle:bytes.toString('base64')},retryFailed)
    })
  }
  async importOffline(bytes,{retryFailed=false}={}) {
    if (this.state.pending !== null) fail('pending')
    return this.run('importing',async()=>{
      await this.stage(this.offlineDocument(bytes),retryFailed)
      this.view.lastImport='verified'
    })
  }
  offlineDocument(bytes) {
    if (bytes.length > offlineLimit) fail('invalid-content')
    let document
    try { document=JSON.parse(bytes.toString('utf8')) } catch { fail('invalid-content') }
    if (document?.schemaVersion !== 1 || Object.keys(document).some(key=>!['schemaVersion','manifest','bundle'].includes(key))) fail('invalid-content')
    return {manifest:document.manifest,bundle:document.bundle}
  }
  /** Native selection and bounded reads stay within the Host transaction.
   * Cancelling selection preserves the preceding offer and configuration state.
   */
  async importSelected(selectFile,{retryFailed=false}={}) {
    if(this.state.pending!==null)fail('pending')
    const previous={...this.view}
    return this.run('importing',async()=>{
      const path=await selectFile(this.abort.signal)
      this.abort.signal.throwIfAborted()
      if(path===null){this.view={...previous,lastImport:'cancelled'};return}
      const bytes=await selectedFile(path,this.abort.signal)
      await this.stage(this.offlineDocument(bytes),retryFailed)
      this.view.lastImport='verified'
    })
  }
  async selectPolicy(policy) {
    if (!['stable','development'].includes(policy)) fail('invalid-channel')
    if (this.operation !== null || this.state.pending !== null) fail('busy')
    return this.run('selecting',async()=>{
      await this.save({...this.state,policy})
      this.policy=policy;this.offer=null
      this.view={...this.view,state:'current',availableRevision:0,downloadedBytes:0,totalBytes:0}
    })
  }
  async close() { this.closed=true;this.abort?.abort();await this.operation }
}
