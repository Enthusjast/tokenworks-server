import {createSnapshotStore} from '@deepseek-ai/dsh-client-store'

/** The school sign-in view acknowledges a committed render with a loaded
 * public profile and account state. The configuration waiting page cannot do so.
 */
export function configurationModel(remote,reloadClient) {
  const state=createSnapshotStore({status:null,busy:false,failed:false})
  let disposed=false,mounted=false,generation=0,timer,refreshPending=false,reloadPending=false
  const update=patch=>{if(!disposed)state.update(draft=>Object.assign(draft,patch))}
  const value=response=>{if(!response.ok)throw Error('Configuration request failed');return response.value}
  async function run(operation,recover=false) {
    if(disposed||state.getSnapshot().busy)return
    const current=generation,wasActive=state.getSnapshot().status?.active===true
    clearTimeout(timer);update({busy:true,failed:false})
    try {
      let status=value(await operation())
      if(disposed||current!==generation)return
      // OIDC's own client reads configuration once during plugin activation.
      // Reload the blocked first-run client after recovery so all consumers
      // initialize against the now-live Host services before health confirmation.
      if(recover&&!wasActive&&status.active)reloadPending=true
      if(reloadPending&&status.consumersReady&&!status.busy){reloadPending=false;reloadClient();return}
      if(!reloadPending&&mounted&&status.awaitingConfirmation&&status.consumersReady&&!status.busy) {
        status=value(await remote.confirmStartup())
        if(disposed||current!==generation)return
      }
      update({status})
      if(status.busy || status.active&&!status.consumersReady || mounted&&status.awaitingConfirmation)timer=setTimeout(refresh,1000)
    } catch(error) {if(current===generation)update({failed:true})}
    finally {
      update({busy:false})
      if(!disposed&&refreshPending){refreshPending=false;void refresh()}
    }
  }
  const refresh=()=>run(()=>remote.status())
  return {state,refresh,
    schoolViewReady(){mounted=true;void refresh()},
    check:()=>run(()=>remote.check(false)),retry:()=>run(()=>remote.check(true)),download:()=>run(()=>remote.download(),true),
    importOffline:retryFailed=>run(()=>remote.importOffline(retryFailed),true),
    selectPolicy:policy=>run(()=>remote.selectPolicy(policy)),
    reset(){generation++;mounted=false;reloadPending=false;clearTimeout(timer);update({status:null});if(state.getSnapshot().busy)refreshPending=true;else void refresh()},
    dispose(){disposed=true;reloadPending=false;clearTimeout(timer)},
  }
}

// Startup gate view. While the status is unread, or the school services are still starting, the gate only
// covers the workspace (with a spinner after a moment), so a slow start (a keychain prompt, antivirus scanning
// new files, a slow disk) does not put the configuration panel, with its channel switch and offline import, in
// front of students. The panel appears once the state needs the user (missing, restart, issue, update) or the
// wait runs past GATE_PANEL_MS. The panel lives only in this gate (there is no settings page for it), so the
// development channel and offline import stay reachable whenever the configuration needs attention.
export const GATE_SPINNER_MS=1500
export const GATE_PANEL_MS=30_000
export function gateView(status,waitedLong) {
  if(status?.active&&status.consumersReady)return 'none'
  const pending=!status||(status.active&&!status.consumersReady&&!status.restartRequired&&!status.issue&&status.state!=='available')
  return pending&&!waitedLong?'cover':'panel'
}
