/** Owns configuration activation for one Host lifetime. Updated configurations
 * wait for restart; first-run recovery may activate before consumers exist.
 * Only the renderer's confirmation, with live consumers, commits a trial.
 */
export class ConfigurationStartup {
  constructor({updates,seed,publish,healthy}) {
    this.updates=updates;this.seed=seed;this.publish=publish;this.healthy=healthy
    this.initialized=false;this.active=false;this.closed=false;this.operation=null
  }
  status() {
    return {...this.updates.snapshot(),active:this.active,consumersReady:this.active&&this.healthy(),
      busy:this.operation!==null,awaitingConfirmation:this.active&&this.updates.state.trial!==null,
      restartRequired:this.active&&this.updates.state.pending!==null&&this.updates.state.trial===null}
  }
  async exclusive(action) {
    if (this.closed || this.operation!==null) return this.status()
    this.operation=Promise.resolve().then(action)
    try { await this.operation } finally { this.operation=null }
    return this.status()
  }
  async activate() {
    if (this.active || this.closed) return
    await this.updates.run('loading',async()=>{
      const configuration=await this.updates.prepare()
      if (configuration!==null && !this.closed) {
        this.publish(configuration)
        this.active=true
      }
    })
  }
  async begin() {
    await this.updates.run('loading',async()=>{
      await this.updates.init()
      await this.updates.seed(this.seed)
      this.initialized=true
    })
    if (!this.initialized || this.closed) return
    await this.activate()
    if (!this.active && this.updates.snapshot().issue===null) {
      await this.updates.check()
      if (this.updates.snapshot().state==='available' && !this.closed) await this.updates.download()
      if (this.updates.snapshot().state==='ready' && !this.closed) await this.activate()
    }
  }
  start() { return this.exclusive(()=>this.begin()) }
  check(retryFailed) {
    return this.exclusive(async()=>{
      // A start that failed on a busy disk left nothing to check; the button repeats the start instead of doing nothing.
      if (!this.initialized) return this.begin()
      await this.updates.check({retryFailed})
    })
  }
  download() {
    return this.exclusive(async()=>{
      if (!this.initialized || this.updates.snapshot().state!=='available') return
      await this.updates.download()
      if (['ready','current'].includes(this.updates.snapshot().state) && !this.closed) await this.activate()
    })
  }
  importOffline(selectFile,retryFailed) {
    return this.exclusive(async()=>{
      if(!this.initialized||this.updates.state.pending!==null)return
      await this.updates.importSelected(selectFile,{retryFailed})
      if(['ready','current'].includes(this.updates.snapshot().state)&&!this.closed)await this.activate()
    })
  }
  selectPolicy(policy) {
    return this.exclusive(async()=>{
      if(!this.initialized||this.updates.state.pending!==null)return
      await this.updates.selectPolicy(policy)
    })
  }
  confirmStartup() {
    return this.exclusive(async()=>{
      if (!this.active || !this.healthy() || this.updates.state.trial===null) return
      await this.updates.run('confirming',()=>this.updates.ready())
    })
  }
  async close() {
    this.closed=true
    await this.updates.close()
    await this.operation
  }
}
