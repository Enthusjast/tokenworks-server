import { launchSandboxed } from './launch.js'
import { browserAvailable, ensureBrowserExecutable, directSearchResultURL, isCiteableSearchResultURL, isSearchResultRelevant, searchURL, webSearchResult } from './core.js'

export const name = 'web-search-browser'
export const inject = ['web']
export const WEB_SEARCH_PROVIDER_ID = 'chatecnu-managed-browser'

async function collectSearch(page, engine, query) {
  const selectors = engine === 'baidu'
    ? ['#results .c-result', '#results .result', '.c-result', '#content_left .result', '#content_left .c-container']
    : ['#b_results > li.b_algo', '#b_results .b_algo']
  await page.waitForSelector(selectors.join(','), { timeout: 5_000 }).catch(() => {})
  // Bing can initially expose stale placeholder rows before replacing them
  // with the requested market's results. Allow that short DOM hand-off to
  // finish, then reject rows that share no meaningful term with the query.
  await page.waitForTimeout(500)
  const results = await page.locator(selectors.join(',')).evaluateAll((elements, currentEngine) => elements.slice(0, 12).map(element => {
    // Search engines often put a breadcrumb/domain link before the result
    // heading. Select the semantic heading explicitly before any other link.
    const anchor = element.querySelector('h2 a') ?? element.querySelector('h3 a') ?? element.querySelector('a[href]')
    const snippet = element.querySelector('.b_caption p, .c-abstract, .content-right_8Zs40, p')
    let directURL = ''
    if (currentEngine === 'baidu') {
      try {
        const metadata = JSON.parse(element.getAttribute('data-log') ?? '{}')
        if (/^https?:/i.test(metadata.mu ?? '')) directURL = metadata.mu
      } catch {}
    }
    return {
      title: anchor?.textContent?.trim() ?? '',
      url: directURL || (anchor instanceof HTMLAnchorElement ? anchor.href : ''),
      snippet: snippet?.textContent?.trim() ?? '',
    }
  }), engine).catch(() => [])
  return results
    .filter(result => result.title && /^https?:/i.test(result.url))
    .map(result => ({ ...result, url: directSearchResultURL(engine, result.url) }))
    .filter(result => isCiteableSearchResultURL(result.url))
    .filter(result => isSearchResultRelevant(query, result))
}

async function search(page, query) {
  const failures = []
  let reachedEngine = false
  for (const engine of ['bing', 'baidu']) {
    try {
      await page.goto(searchURL(engine, query), { waitUntil: 'domcontentloaded', timeout: 30_000 })
      reachedEngine = true
      const results = await collectSearch(page, engine, query)
      if (results.length > 0) return webSearchResult(results)
      failures.push(`${engine}: no structured results`)
    } catch (error) {
      failures.push(`${engine}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (reachedEngine) return webSearchResult([])
  throw new Error(`web search failed (${failures.join('; ')})`)
}

export function createBrowserSearchProvider(ctx, { idleMs = 3 * 60 * 1000 } = {}) {
  const lifetime = new AbortController()
  let browserPromise
  let closingPromise
  let disposed = false
  let inFlight = 0
  let idleTimer

  function clearIdleTimer() {
    if (idleTimer !== undefined) { clearTimeout(idleTimer); idleTimer = undefined }
  }

  function scheduleIdleClose() {
    clearIdleTimer()
    if (disposed || inFlight > 0 || browserPromise === undefined || !(idleMs > 0)) return
    idleTimer = setTimeout(() => {
      idleTimer = undefined
      if (disposed || inFlight > 0 || browserPromise === undefined) return
      const closing = browserPromise
      browserPromise = undefined
      let tracked
      tracked = closing.then(browser => browser.close?.()).catch(() => {}).finally(() => {
        if (closingPromise === tracked) closingPromise = undefined
      })
      closingPromise = tracked
    }, idleMs)
    idleTimer.unref?.()
  }

  async function searchBrowser(retried = false) {
    if (disposed) throw new Error('Browser search provider has been disposed')
    if (browserPromise === undefined) {
      // Keep playwright-core off the Host startup path; load it with the first search.
      const pending = import('playwright-core').then(async ({ chromium }) => launchSandboxed(options => chromium.launch(options), {
        executablePath: await ensureBrowserExecutable(lifetime.signal),
        headless: true,
        args: ['--disable-component-update', '--no-default-browser-check'],
      }, { warn: message => { if (ctx.logger) ctx.logger.warn(message); else console.warn(message) } })).then(async browser => {
        if (disposed) {
          await browser.close?.().catch(() => {})
          throw new Error('Browser search provider has been disposed')
        }
        if (typeof browser.once === 'function') {
          browser.once('disconnected', () => {
            if (browserPromise === pending) browserPromise = undefined
          })
        }
        return browser
      }).catch(error => {
        if (browserPromise === pending) browserPromise = undefined
        throw error
      })
      browserPromise = pending
    }
    const current = browserPromise
    const browser = await current
    if (disposed) throw new Error('Browser search provider has been disposed')
    if (typeof browser.isConnected === 'function' && !browser.isConnected()) {
      if (browserPromise === current) browserPromise = undefined
      if (retried) throw new Error('Search browser disconnected immediately after launch')
      return searchBrowser(true)
    }
    return browser
  }

  async function providerSearch(request, signal) {
    signal?.throwIfAborted()
    clearIdleTimer()
    inFlight += 1
    try {
      const browser = await searchBrowser()
      if (disposed) throw new Error('Browser search provider has been disposed')
      signal?.throwIfAborted()
      // DSH's official web_search may execute several queries concurrently. Each
      // request receives its own isolated page so navigation cannot race.
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
      const abort = () => { void page.close().catch(() => {}) }
      signal?.addEventListener('abort', abort, { once: true })
      try {
        signal?.throwIfAborted()
        const result = await search(page, request.query)
        signal?.throwIfAborted()
        return result
      } finally {
        signal?.removeEventListener('abort', abort)
        await page.close().catch(() => {})
      }
    } finally {
      inFlight -= 1
      scheduleIdleClose()
    }
  }

  const provider = {
    id: WEB_SEARCH_PROVIDER_ID,
    available: browserAvailable,
    search: providerSearch,
  }

  ctx.effect(() => () => {
    disposed = true
    lifetime.abort()
    clearIdleTimer()
    return Promise.allSettled([
      browserPromise?.then(browser => browser.close()).catch(() => {}),
      closingPromise,
    ])
  })
  return provider
}

export function apply(ctx) { ctx.web.registerSearchProvider(createBrowserSearchProvider(ctx)) }
