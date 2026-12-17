import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { canonicalSkillName, skillToggleSettings } from '../lib/view-model.js'

/** Settings-page actions own remote work; the component receives observable data only. */
export function skillCenterModel(form, remote, pickDirectory, sessionSkills) {
  const state = createSnapshotStore({ catalog: [], loaded: false, loading: false, busy: false, failed: false })
  let disposed = false, generation = 0, catalogAbort
  async function reload() {
    const current = ++generation
    catalogAbort?.abort()
    const abort = catalogAbort = new AbortController(), sessionId = sessionSkills.current.getSnapshot().key
    state.update(draft => { draft.loading = true; draft.failed = false; draft.catalog = draft.catalog.filter(row => row.source !== 'session') })
    try {
      const response = await remote.catalog()
      if (disposed || current !== generation) return false
      if (!response.ok) throw new Error('Skill catalog unavailable')
      const catalog = [...response.value.skills]
      if (sessionId !== undefined) {
        const project = await sessionSkills.remote.list({ sessionId }, abort.signal)
        if (disposed || current !== generation) return false
        if (!project.ok) throw new Error('Session skill catalog unavailable')
        const known = new Set(catalog.map(row => canonicalSkillName(row.name)))
        catalog.push(...project.value.skills.filter(row => !known.has(canonicalSkillName(row.name)))
          .map(row => ({ ...row, source:'session', available:true, removable:false })))
      }
      state.update(draft => { draft.catalog = catalog; draft.loaded = true })
      return true
    } catch (error) {
      // Catalog failures remain visible and keep the last accepted rows read-only.
      if (!disposed && current === generation) state.update(draft => { draft.failed = true })
      return false
    } finally {
      if (!disposed && current === generation) state.update(draft => { draft.loading = false })
    }
  }
  async function act(operation) {
    if (disposed || state.getSnapshot().busy) return false
    state.update(draft => { draft.busy = true; draft.failed = false })
    try {
      if (!await operation()) throw new Error('Skill operation not accepted')
      // A mutation can succeed even if the subsequent refresh fails. Keep that
      // distinction so a successful create is not offered as a duplicate retry.
      if (!disposed) await reload()
      return true
    } catch (error) {
      if (!disposed) state.update(draft => { draft.failed = true })
      return false
    } finally {
      if (!disposed) state.update(draft => { draft.busy = false })
    }
  }
  return {
    state, reload,
    create: input => act(async () => (await remote.create(input)).ok),
    remove: name => act(async () => (await remote.trashPersonalSkill(name)).ok),
    importDirectory: () => act(async () => {
      const path = await pickDirectory()
      if (disposed) return false
      return path === null || (await remote.importDirectory(path)).ok
    }),
    toggle: (name, enabled) => act(async () => {
      const snapshot = form.getSnapshot()
      if (snapshot.status !== 'ready' || !snapshot.writable) return false
      const next = skillToggleSettings(snapshot.value, name, enabled)
      return form.mutate(Object.entries(next).map(([field, value]) => ({ op: 'set', path: [field], value })), snapshot.revision)
    }),
    dispose() { disposed = true; generation++; catalogAbort?.abort() },
  }
}
