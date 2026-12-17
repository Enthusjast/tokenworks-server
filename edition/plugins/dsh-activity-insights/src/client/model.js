import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'

/** Remote work belongs to the settings registration; components get a hook and actions. */
export function activityModel(remote, timeZone) {
  const state = createSnapshotStore({ status: 'loading', value: null, progress: null })
  let disposed = false, active, timer, controller, epoch = 0
  async function load(refresh = false) {
    if (disposed || active) return
    const current = ++epoch
    controller = new AbortController()
    const signal = controller.signal
    const timeout = setTimeout(() => controller.abort(), 45000)
    const update = patch => {
      if (!disposed && current === epoch) state.update(draft => Object.assign(draft, patch))
    }
    update({ status: state.getSnapshot().value ? 'refreshing' : 'loading', progress: null })
    let polling = false
    const poll = async () => {
      if (polling) return
      polling = true
      try {
        const result = await remote.progress(signal)
        if (result.ok) update({ progress: result.value })
      } catch (error) { /* Snapshot reports connection failure; progress is advisory. */ }
      finally { polling = false }
    }
    timer = setInterval(() => { void poll() }, 200)
    active = (async () => {
      try {
        const response = await remote.snapshot(JSON.stringify({ timeZone, refresh }), signal)
        if (!response.ok) throw new Error('Activity unavailable')
        update({ status: 'ready', value: response.value, progress: null })
      } catch (error) {
        update({ status: 'error', progress: null })
      } finally { clearInterval(timer); clearTimeout(timeout); active = undefined }
    })()
    return active
  }
  function clearProfile() {
    if (disposed) return
    epoch++
    if (active) controller?.abort()
    state.update(draft => {
      if (draft.value) draft.value.profile = { displayName: null, organization: null, affiliation: null, connected: false }
    })
  }
  async function accountChanged() {
    if (disposed) return
    clearProfile()
    if (active) await active
    await load(true)
  }
  return { state, load, accountChanged, clearProfile, dispose() { disposed = true; epoch++; clearInterval(timer); controller?.abort() } }
}
