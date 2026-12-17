import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { pluginOrigins } from './about.js'

/** Own remote reads at the settings registration, keeping the view limited to state and actions. */
export function inventoryModel(components, plugins) {
  const state = createSnapshotStore({ status: 'loading', value: null, pluginsStatus: 'loading', groups: null })
  let disposed = false, active, readingPlugins, epoch = 0
  const update = (current, patch) => { if (!disposed && current === epoch) state.update(draft => Object.assign(draft, patch)) }
  async function loadPlugins() {
    if (disposed || readingPlugins || !state.getSnapshot().value) return
    const current = epoch
    update(current, { pluginsStatus: 'loading' })
    readingPlugins = (async () => { try {
      const response = await plugins.list()
      if (!response.ok) throw Error('Plugin inventory unavailable')
      update(current, { pluginsStatus: 'ready', groups: pluginOrigins(response.value.entries, state.getSnapshot().value.release.plugins) })
    } catch (error) { update(current, { pluginsStatus: 'error' }) }
    finally { readingPlugins = undefined } })()
    return readingPlugins
  }
  async function load() {
    if (disposed || active) return
    const current = epoch
    update(current, { status: 'loading' })
    active = (async () => { try {
      const response = await components.list()
      if (!response.ok) throw Error('Component inventory unavailable')
      update(current, { status: 'ready', value: response.value })
      if (!disposed && current === epoch) await loadPlugins()
    } catch (error) { update(current, { status: 'error' }) }
    finally { active = undefined } })()
    return active
  }
  async function reset() {
    const current = ++epoch
    await active
    await readingPlugins
    if (!disposed && current === epoch) await load()
  }
  return { state, load, loadPlugins, reset, dispose() { disposed = true; epoch++ } }
}
