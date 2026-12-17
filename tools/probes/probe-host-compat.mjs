// Host interface helpers shared by the runtime probes. They follow the DSH 0.3
// host shapes of the locked kernel (0.3.0-rc.2); the 0.2.2-rc.5 branches were
// removed with the plugins' DSH lower bound (>=0.3.0-rc.2, audit batch B).

/**
 * Load the native tool root, `@deepseek-ai/dsh-tool-registry-native`
 * (upgrade guide v0.2.3-alpha.2/tool-registry-roots).
 * @param load - the probe's resolver.
 * @returns the plugin module to pass to `ctx.plugin()`.
 */
export async function loadNativeToolRoot(load) {
  return load('@deepseek-ai/dsh-tool-registry-native')
}

/**
 * The signed browser login URL of a running Host. Token authentication
 * contributes it to `webserver/entry-url`, which must be emitted with the
 * WebServer as thisArg so isolated listeners receive it (guide
 * v0.2.2-rc.2/connection-page-peer, bundle/web-app/src/index.ts).
 * @param ctx - the Host root context.
 * @param baseUrl - the Host origin with a trailing slash.
 * @returns the URL whose GET answers 303 with the session cookie.
 */
export function authenticatedEntryUrl(ctx, baseUrl) {
  const webServer = ctx.webServer
  if (webServer === undefined) throw Error('Host has no webServer to publish an entry URL')
  const entries = []
  ctx.emit(webServer, 'webserver/entry-url', baseUrl, entries)
  const url = entries.find(entry => entry.label === 'dsh web')?.url
  if (typeof url !== 'string') throw Error('Host published no authenticated "dsh web" entry URL')
  return url
}

/**
 * The enclosing execution's token of a nested call: `parent.token`
 * (contracts.ts ToolCallParent, guide tool-call-parent).
 * @param parent - `exec.parent` of a nested call.
 * @returns the token, or undefined for a model-direct call.
 */
export function toolParentToken(parent) {
  return parent?.token
}

/**
 * The `parent` a probe passes when it builds a nested call itself:
 * `{ token, host }` (contracts.ts ToolCallParent; undefined host = local).
 * @param tools - `ctx.tools` (unused; kept for the callers' signature).
 * @param exec - the enclosing ToolExecution.
 */
export function nestedToolParent(tools, exec) {
  return { token: exec.token, host: exec.host }
}

/**
 * The source argument of `new ToolExecutionPipeline(ctx, source)` for nested
 * calls. It is required and resolves the entry the scope's root offers,
 * honouring the model step (as test-support/tool-testkit does).
 * @param tools - `ctx.tools`.
 * @returns the source.
 */
export function nestedPipelineSource(tools) {
  return {
    get(name, scope, toolStep) {
      const tool = tools.get(name, scope)
      return tool !== undefined && (toolStep?.declares(tool) ?? true) ? tool : undefined
    },
  }
}

/**
 * Mount what a bare probe Context needs below `@deepseek-ai/dsh-system-prompt`:
 * the prompt service injects `sessionProjections`, which injects the abstract
 * `sessionData` service (guides session-data-package and
 * session-data-service-binding). Desktop profiles mount the persisted
 * provider; a probe mounts this in-memory one, which, like the official
 * MemorySessionDataService test kit, creates array data and has no stored
 * Sessions to open.
 * @param ctx - bare probe context.
 * @param load - the probe's resolver.
 * @returns true (the session layer is mounted).
 */
export async function mountSessionLayer(ctx, load) {
  const { checkSessionLog } = await load('@deepseek-ai/dsh-session')
  const { SessionDataService, ArraySessionData, appendInheritedSeedMarker } = await load('@deepseek-ai/dsh-session-data')
  class ProbeSessionData extends SessionDataService {
    createData(header, options) {
      return Promise.resolve().then(() => {
        const log = checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, 'snapshot')
        if (options.parentSource !== undefined) appendInheritedSeedMarker(log)
        return new ArraySessionData(log, this)
      })
    }

    open(id) {
      return Promise.resolve().then(() => {
        this.assertLive(id)
        throw Error(`synthetic probe has no stored Session "${id}"`)
      })
    }
  }
  if (ctx.get('sessionData') === undefined) await ctx.plugin(ProbeSessionData)
  if (ctx.get('sessionProjections') === undefined) await ctx.plugin((await load('@deepseek-ai/dsh-session-projection')).default)
  return true
}

/**
 * A factory for standalone writable Sessions outside any SessionStore:
 * `Session.fromData()` from `@deepseek-ai/dsh-session-store` consumes data
 * created by `ctx.sessionData` (guide session-construction-data).
 * @param ctx - context with `sessionData` mounted (see mountSessionLayer).
 * @param load - the probe's resolver.
 * @returns `(header, seed?) => Promise<Session>`; a seeded call rebuilds a recorded log.
 */
export async function sessionFactory(ctx, load) {
  const { Session } = await load('@deepseek-ai/dsh-session-store')
  return async (header, seed = []) => {
    const data = await ctx.sessionData.create(header, seed.length > 0 ? { seed } : {})
    return Session.fromData(data, { mode: seed.length > 0 ? 'restore' : 'create' })
  }
}
