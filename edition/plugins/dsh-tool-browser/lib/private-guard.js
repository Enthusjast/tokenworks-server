// Keep the managed browser off this computer and private networks unless the user approved the origin.
//
// The permission check sees only the URL the Agent typed. A public page can still redirect, script or link
// its way to http://127.0.0.1/ or an intranet host, and the following snapshot would hand that page to the
// model. This guard therefore decides again for every request the browser makes, and once more before page
// content is returned.
//
// An origin is approved for the session only after a navigate call prompted the user and the user confirmed
// it. Under danger-full-access nothing is restricted while active, without persisting origin approvals.
import { classifyLocalNetwork, normalizeURL, untrustedPage } from './core.js'

const CACHE_LIMIT = 512
const PENDING_CALL_LIMIT = 256

const originOf = raw => {
  try {
    const url = new URL(raw)
    if (url.protocol === 'http:' || url.protocol === 'https:') return url
    if (url.protocol === 'ws:' || url.protocol === 'wss:') {
      const mapped = new URL(url.href)
      mapped.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
      return mapped
    }
    return undefined
  } catch { return undefined }
}

const callIdOf = exec => (typeof exec?.callId === 'string' && exec.callId.length > 0 ? exec.callId : undefined)

export function privateNetworkMessage(origins) {
  return `The browser was stopped from reaching ${[...new Set(origins)].join(', ')}, which is on this computer or a private network and was not approved. `
    + 'The page content was withheld. To use it, open that address with action=navigate so the user can confirm.'
}

export class PrivateNetworkGuard {
  constructor({ resolve = classifyLocalNetwork, ttlMs = 5_000, now = Date.now } = {}) {
    this.resolve = resolve
    this.ttlMs = ttlMs
    this.now = now
    this.approved = new Set()
    this.pendingByExec = new WeakMap()
    this.pendingByCallId = new Map()
    this.unrestricted = false
    this.unrestrictedProvider = undefined
    this.cache = new Map()
    this.cacheEpoch = 0
    this.stopped = []
  }

  isUnrestricted() {
    return typeof this.unrestrictedProvider === 'function' ? Boolean(this.unrestrictedProvider()) : this.unrestricted
  }

  /** A navigate call to this URL ran after user confirmation for this origin. */
  approve(raw) { this.approved.add(new URL(normalizeURL(raw)).origin) }

  /** Record that tools/pre-execute is prompting the user for this specific private navigate call. */
  notePrompted(exec, raw) {
    if (!exec || typeof exec !== 'object') return
    try {
      const origin = new URL(normalizeURL(raw)).origin
      this.pendingByExec.set(exec, origin)
      const callId = callIdOf(exec)
      if (callId) {
        if (this.pendingByCallId.size >= PENDING_CALL_LIMIT) this.pendingByCallId.clear()
        this.pendingByCallId.set(callId, origin)
      }
    } catch {}
  }

  /** Clear any pending private-target prompt bound to this specific call. */
  clearPrompted(exec) {
    if (!exec || typeof exec !== 'object') return
    this.pendingByExec.delete(exec)
    const callId = callIdOf(exec)
    if (callId) this.pendingByCallId.delete(callId)
  }

  /** Approve this origin only if pre-execute prompted the user for this exact call (never under full access). */
  approveIfPrompted(exec, raw) {
    if (!exec || typeof exec !== 'object') return false
    const callId = callIdOf(exec)
    const expected = this.pendingByExec.get(exec) ?? (callId ? this.pendingByCallId.get(callId) : undefined)
    this.clearPrompted(exec)
    if (!expected || this.isUnrestricted()) return false
    try {
      const origin = new URL(normalizeURL(raw)).origin
      if (origin !== expected) return false
      this.approved.add(origin)
      return true
    } catch { return false }
  }

  isApproved(raw) {
    const url = originOf(raw)
    return url !== undefined && this.approved.has(url.origin)
  }

  // One lookup per host and interval: a page makes dozens of requests to the same few hosts.
  // Timeouts, lookup errors and proxy fake-IPs are never cached after settling, and { fresh: true }
  // lookups never overwrite an existing verified cache entry before settling.
  local(url, { fresh = false } = {}) {
    const host = url.hostname
    const at = this.now()
    if (!fresh) {
      const cached = this.cache.get(host)
      if (cached && at - cached.at < this.ttlMs) return cached.value
    }
    const epoch = ++this.cacheEpoch
    let settled = false
    const entry = { at, epoch, value: undefined }
    const value = Promise.resolve()
      .then(() => this.resolve(url.origin))
      .then(outcome => {
        if (outcome === true || outcome === 'local') return { blocked: true, cacheable: true }
        if (outcome === false || outcome === 'public') return { blocked: false, cacheable: true }
        return { blocked: false, cacheable: false }
      }, () => ({ blocked: false, cacheable: false }))
      .then(result => {
        settled = true
        if (fresh) {
          if (result.cacheable) {
            const current = this.cache.get(host)
            if (!current || current.epoch < epoch) {
              if (this.cache.size >= CACHE_LIMIT) this.cache.clear()
              this.cache.set(host, { at: this.now(), epoch, value: Promise.resolve(result.blocked) })
            }
          }
        } else if (!result.cacheable && this.cache.get(host) === entry) {
          this.cache.delete(host)
        }
        return result.blocked
      })
    entry.value = value
    if (!fresh && !settled) {
      if (this.cache.size >= CACHE_LIMIT) this.cache.clear()
      this.cache.set(host, entry)
    }
    return value
  }

  /** Whether the browser must not load or show this URL. Non-HTTP(S)/WS(S) URLs (about:, data:, blob:) pass. */
  async blocks(raw, options) {
    if (this.isUnrestricted()) return false
    const url = originOf(raw)
    if (url === undefined || this.approved.has(url.origin)) return false
    return this.local(url, options)
  }

  #recordStopped(origin) {
    if (!origin || this.stopped.includes(origin)) return
    if (this.stopped.length >= 256) this.stopped.shift()
    this.stopped.push(origin)
  }

  /** Main-frame navigations stopped since the last call; the caller reports them to the model. */
  takeStopped() {
    const stopped = [...new Set(this.stopped)]
    this.stopped = []
    return stopped
  }

  async decide(request) {
    const url = request.url()
    if (!await this.blocks(url)) return false
    let frame
    try { frame = request.frame() } catch { frame = undefined }
    const navigation = request.isNavigationRequest()
    // An approved private page may load from its own network (a local app calling its local API).
    // Moving the page to another private origin still needs its own confirmation.
    if (!navigation && frame && this.isApproved(frame.url())) return false
    if (navigation && frame && frame.parentFrame() === null) this.#recordStopped(originOf(url)?.origin ?? new URL(url).origin)
    return true
  }

  async decideWebSocket(ws) {
    return this.blocks(ws.url(), { fresh: true })
  }

  #allAncestorsApproved(frame) {
    let parent = frame.parentFrame?.()
    if (!parent) return false
    while (parent) {
      if (!this.isApproved(parent.url())) return false
      parent = parent.parentFrame?.()
    }
    return true
  }

  // Playwright does not hand the hops of an HTTP redirect to route handlers, so a 30x can still carry a
  // frame to a private page. Its content is withheld from the model (see readable); this also takes
  // the frame off that address, so its scripts stop and later clicks cannot act on it.
  async leave(page, frame) {
    const url = frame.url()
    if (!await this.blocks(url, { fresh: true })) return
    if (frame.parentFrame() !== null) {
      if (this.#allAncestorsApproved(frame)) return
      if (frame.url() !== url) return
      if (typeof frame.goto === 'function') await frame.goto('about:blank').catch(() => {})
      return
    }
    if (frame.url() !== url) return
    const origin = originOf(url)?.origin
    if (origin) this.#recordStopped(origin)
    await page.goto('about:blank').catch(() => {})
  }

  watch(page) {
    page.on('framenavigated', frame => { void this.leave(page, frame).catch(() => {}) })
  }

  /** Decide every HTTP(S) and WebSocket request of a Playwright browser context. Routing turns Chromium's HTTP cache off. */
  async install(context) {
    await context.route('**/*', async route => {
      let abort = false
      try { abort = await this.decide(route.request()) } catch { abort = false }
      // The page may close while the lookup is pending; a route that is gone needs no answer.
      try { await (abort ? route.abort('blockedbyclient') : route.fallback()) } catch {}
    })
    if (typeof context.routeWebSocket === 'function') {
      await context.routeWebSocket(/.*/, async ws => {
        let abort = true
        try { abort = await this.decideWebSocket(ws) } catch { abort = true }
        try {
          if (abort) await ws.close({ code: 1008, reason: 'Blocked by private network guard' })
          else ws.connectToServer()
        } catch {}
      })
    }
    if (typeof context.addInitScript === 'function') {
      // Playwright's routeWebSocket does not wrap WebSocketStream; disable it in frames as defense in depth.
      await context.addInitScript(() => {
        try { delete globalThis.WebSocketStream } catch {}
        try { Object.defineProperty(globalThis, 'WebSocketStream', { value: undefined, configurable: false, writable: false }) } catch {}
      })
    }
    for (const page of context.pages()) this.watch(page)
    context.on('page', page => this.watch(page))
  }
}

const withheldPage = url => ({
  ...untrustedPage({ title: '', url, text: privateNetworkMessage([originOf(url)?.origin ?? new URL(url).origin]) }),
  withheld: 'private-network',
})

// Page content is returned only for a page the guard would also let the browser load. We check fresh
// before read(), observe any main-frame navigations or leave() evictions during read(), and re-check
// after read() whenever the URL changed or read() took long enough for DNS to shift.
export async function readable(guard, page, read) {
  const before = page.url()
  if (await guard.blocks(before, { fresh: true })) return withheldPage(before)
  const stoppedBefore = guard.stopped.length
  const startedAt = guard.now()
  const navigated = new Set()
  const onNavigated = frame => {
    if (frame?.parentFrame?.() === null) {
      const target = frame.url?.()
      if (typeof target === 'string') navigated.add(target)
    }
  }
  const listening = typeof page.on === 'function'
  if (listening) page.on('framenavigated', onNavigated)
  let content
  try {
    content = await read(page)
  } finally {
    if (listening) {
      if (typeof page.off === 'function') page.off('framenavigated', onNavigated)
      else if (typeof page.removeListener === 'function') page.removeListener('framenavigated', onNavigated)
    }
  }
  if (guard.stopped.length > stoppedBefore) {
    return withheldPage(guard.stopped[guard.stopped.length - 1])
  }
  for (const url of navigated) {
    if (url !== before && await guard.blocks(url, { fresh: true })) return withheldPage(url)
  }
  const after = page.url()
  if ((after !== before || guard.now() - startedAt >= 500) && await guard.blocks(after, { fresh: true })) {
    return withheldPage(after)
  }
  if (typeof content?.url === 'string' && content.url !== after && content.url !== before && await guard.blocks(content.url, { fresh: true })) {
    return withheldPage(content.url)
  }
  return content
}

export async function readableTabs(guard, tabs) {
  return Promise.all(tabs.map(async tab => await guard.blocks(tab.url, { fresh: true }) ? { ...tab, title: '', withheld: 'private-network' } : tab))
}

// Report a main-frame navigation the guard stopped during this action: as the error when the action
// failed because of it, otherwise as a note beside the result (a click that tried to leave the page).
export async function guarded(guard, action) {
  guard.takeStopped()
  let result
  try { result = await action() } catch (error) {
    const stopped = guard.takeStopped()
    if (stopped.length > 0) throw new Error(privateNetworkMessage(stopped), { cause: error })
    throw error
  }
  const stopped = guard.takeStopped()
  return stopped.length > 0 && result && typeof result === 'object' ? { ...result, privateNetwork: privateNetworkMessage(stopped) } : result
}

// One guard per live Agent, like the managed browser itself; the permission check reads the same one.
const guards = new WeakMap()
export function guardFor(owner) {
  let guard = guards.get(owner)
  if (!guard) guards.set(owner, guard = new PrivateNetworkGuard())
  return guard
}
