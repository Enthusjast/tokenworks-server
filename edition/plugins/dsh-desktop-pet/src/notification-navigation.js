export function installNotificationNavigation(ctx, invoke, environment = window) {
  let disposed = false, busy = false, timer, openedKey
  let snapshot = { desktop: false, delivery: 'available', sources: [] }
  const listeners = new Set()
  const status = { getSnapshot: () => snapshot, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) } }
  // DSH 0.2 keeps the selected session in the UI scope adapter. The session
  // catalog still exists, but no longer exposes a `current` selection.
  const selection = ctx.uiSession.adapter.current
  const current = () => {
    const value = selection.getSnapshot()
    return value.props.sessionId ?? ''
  }
  const poll = async () => {
    if (disposed || busy) return
    busy = true
    let opening = false
    try {
      const result = await invoke({ sessionId: current(), visible: ctx.get('notificationActions')?.visible() ?? [], ...(openedKey ? { openedKey } : {}) })
      if (disposed) return
      openedKey = undefined
      const next = { desktop: result.desktop, delivery: result.delivery, sources: result.sources ?? [], pluginProtocol: result.pluginProtocol }
      if (JSON.stringify(snapshot) !== JSON.stringify(next)) { snapshot = next; listeners.forEach(listener => listener()) }
      const target = result.target
      if (target) {
        opening = true
        if (target.plugin) {
          const actions = ctx.get('notificationActions')
          if (!actions) throw Error('Plugin notification navigation unavailable')
          await actions.dispatch(target.plugin)
          if (!disposed) openedKey = target.key
          return
        }
        // Controller navigation selects the real session; no synthetic answer or approval.
        ctx.uiWorkspace.openSession(target.sessionId)
        openedKey = target.key
      }
    } catch (error) {
      // Keep the entry for retry, but do not hide a broken plugin destination.
      if (opening && !disposed) console.warn('Notification navigation failed:', error?.message)
    }
    finally {
      busy = false
      if (!disposed) { environment.clearTimeout(timer); timer = environment.setTimeout(poll, 1000) }
    }
  }
  const focus = () => { void poll() }
  const unsubscribe = selection.subscribe(focus)
  environment.addEventListener('focus', focus)
  void poll()
  return { status, close() { disposed = true; environment.clearTimeout(timer); environment.removeEventListener('focus', focus); unsubscribe(); listeners.clear() } }
}
