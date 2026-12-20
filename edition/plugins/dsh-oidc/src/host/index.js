import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { apply as applyEnterpriseProvider } from './provider/index.js'
import { GatewayDesktopBackend, GatewayWebBackend } from './gateway-backend.js'
import { OIDC_CALLBACK_PATH, publicError } from './oidc.js'
import { PasteWebOidcBackend } from './paste-oidc.js'
import { enterpriseProviderConfig, loadEnterpriseProfiles, publicProfile } from './profile.js'

export const name = 'dsh-oidc'
const remoteInitializers = []
/** WebServer 迟迟不注入时，调用方等这么久就拿到明确的错误，而不是干等到 RPC 超时。 */
const BACKEND_READY_TIMEOUT_MS = 15_000
/** completeLogin 只给 CLI：网关通道上的完整路径。 */
const CLI_ONLY_PATH = '/api/oidcAccounts/completeLogin'

/** 构造后端失败：有 code 的错误原样上抛（配置问题要能被 CLI 认出来），其余统一包成 oidc_backend_unavailable。 */
function backendFailure(cause) {
  if (cause && typeof cause.code === 'string' && cause.code !== '') return cause
  return publicError('oidc_backend_unavailable', `OIDC 登录后端创建失败：${cause?.message ?? String(cause)}`, cause)
}

/** 浏览器发出的请求一定带 origin 或 sec-fetch-*；CLI 两者都没有。 */
function isBrowserRequest(request) {
  const headers = request?.headers ?? {}
  if (headers.origin) return true
  return Object.keys(headers).some(name => name.toLowerCase().startsWith('sec-fetch-'))
}

function requestPath(request) {
  const raw = typeof request?.url === 'string' ? request.url : ''
  const index = raw.indexOf('?')
  return index === -1 ? raw : raw.slice(0, index)
}

export class OidcAccountService extends TypertRemoteService {
  static inject = ['credentials', 'llm']

  constructor(ctx, config = {}) {
    super(ctx, 'oidcAccounts')
    for (const initialize of remoteInitializers) initialize.call(this)
    this.profiles = loadEnterpriseProfiles(config)
    if (config.backend === 'native') throw new Error('The legacy native account bridge has been removed; use the desktop or web Host backend')
    if (this.profiles.size === 0 && config.allowEmptyProfiles !== true) throw new Error('dsh-oidc requires at least one Enterprise Profile')
    this.uiMode = ['external', 'models-only'].includes(config.uiMode) ? config.uiMode : 'standard'
    this.manageProductBrand = config.manageProductBrand !== false
    if (config.configFile !== undefined) {
      const source = config.configFile
      if (!source || typeof source.path !== 'string' || !source.path || typeof source.examplesPath !== 'string' || !source.examplesPath) throw new Error('Invalid enterprise configuration file location')
      this.configFile = { path: source.path, examplesPath: source.examplesPath }
      ctx.inject(['desktopServices'], inner => {
        if (typeof inner.desktopServices.openConfiguration !== 'function') return
        const open = target => inner.desktopServices.openConfiguration(target)
        this.openConfigTarget = open
        inner.effect(() => () => {
          if (this.openConfigTarget === open) this.openConfigTarget = undefined
        }, 'dsh-oidc: configuration file service')
      })
    }
    this.accountStates = new Map()
    const provider = applyEnterpriseProvider(ctx, {
      ...enterpriseProviderConfig(this.profiles),
      createAuthorizationScope: providerID => {
        const profile = [...this.profiles.values()].find(value => value.provider?.id === providerID)
        return profile?.auth ? this.backend.createGatewayScope(profile.id) : undefined
      },
      resolveCredential: async providerID => {
        const profile = [...this.profiles.values()].find(value => value.provider?.id === providerID)
        if (!profile) return undefined
        return this.backend?.resolveGatewayCredential(profile.id)
      },
    })
    const backendOptions = {
          authorizedOrigins: config.authorizedOrigins,
          accountChanged: status => this.notifyAccount(status, { force: true }),
          updateProvider: profile => {
            const profiles = new Map(this.profiles)
            profiles.set(profile.id, profile)
            provider.replaceConfig(enterpriseProviderConfig(profiles))
          },
        }
    // completeLogin 只给 CLI 用：浏览器直接 POST 网关通道时在这里拦下，根本不进网关。
    const disposeCliGuard = ctx.on('webserver/request', async (request, response, next) => {
      if (request?.method !== 'POST' || requestPath(request) !== CLI_ONLY_PATH || !isBrowserRequest(request)) return next()
      response.writeHead(403, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      response.end(JSON.stringify({ ok: false, error: { code: 'oidc_cli_only', message: 'completeLogin 只能由命令行调用' } }))
    })
    ctx.effect(() => () => { disposeCliGuard?.() }, 'dsh-oidc: cli-only guard')
    this.backendMode = config.backend === 'desktop' ? 'desktop' : 'web'
    if (config.backend === 'desktop') {
      this.backend = new GatewayDesktopBackend(ctx, this.profiles, config.desktop ?? {}, backendOptions)
      void this.backend.prefetch()
      ctx.inject(['desktopServices'], inner => {
        this.backend.openExternal = url => inner.desktopServices.openExternal(url)
        inner.effect(() => () => {
          this.backend.openExternal = undefined
          return Promise.all([...this.backend.attempts.values()].filter(value => value.state === 'pending').map(value => this.backend.cancelLogin(value.loginID)))
        }, 'dsh-oidc: external browser service')
      })
    } else {
      const web = config.web ?? {}
      this.backendPaste = web.paste === true
      const requested = Number(config.backendReadyTimeoutMs)
      const timeoutMs = Number.isFinite(requested) && requested > 0 ? requested : BACKEND_READY_TIMEOUT_MS
      this.backendReady = new Promise((resolve, reject) => {
        let settled = false
        let timer
        const finish = error => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (error) reject(error); else resolve()
        }
        timer = setTimeout(() => finish(publicError('oidc_backend_unavailable', `DSH WebServer 未注入：OIDC 登录后端在 ${timeoutMs} 毫秒内没有就绪`)), timeoutMs)
        timer.unref?.()
        ctx.inject(['webServer'], inner => {
          // 无头 Runtime 没有桌面外壳：web.paste 为真时改用粘贴回调（edition/runtime/runtime.patch.yml）。
          let backend
          try {
            backend = this.backendPaste
              ? new PasteWebOidcBackend(inner, this.profiles, web, backendOptions)
              : new GatewayWebBackend(inner, this.profiles, web, backendOptions)
          } catch (cause) {
            finish(backendFailure(cause))
            return
          }
          this.backend = backend
          finish()
          inner.effect(() => () => { if (this.backend === backend) this.backend = undefined }, 'dsh-oidc: web backend')
        })
      })
      // 没人 await 的拒绝不能变成 unhandledRejection 把进程带走；超时之后才注入成功也不受影响（见 callBackend）。
      this.backendReady.catch(() => {})
    }
  }

  async callBackend(method, ...args) {
    if (this.configFile && ['activate', 'configure', 'addCustom', 'updateCustom', 'removeProfile', 'configureModels'].includes(method)) throw new Error('Organization services are managed in the configuration file; edit it and restart the application')
    // 后端已经就绪就不再等那个可能早已拒绝的 Promise：超时之后才注入成功，调用照样可用。
    if (!this.backend) await this.backendReady
    if (typeof this.backend?.[method] !== 'function') throw new Error('This OIDC operation is unavailable in the configured host')
    return this.backend[method](...args)
  }

  /**
   * 回调入口信息：CLI 和 WebUI 据此校验粘贴地址、提示期望的来源、检查代理配置。
   * Web 模式等待后端就绪（超时按 oidc_backend_unavailable 失败），因为回调基址要读注入之后的 WebServer；
   * 桌面模式的回调端口每次登录才定，这里只给出固定路径，其余一律 null。
   */
  async callbackInfo() {
    if (this.backendMode === 'desktop') {
      return { backend: 'desktop', paste: false, callbackBaseURL: '', callbackPath: OIDC_CALLBACK_PATH, redirectURI: '', webHost: null, webPort: null, protocol: null, publicBaseURL: null }
    }
    if (!this.backend) await this.backendReady
    const backend = this.backend
    if (!backend) throw publicError('oidc_backend_unavailable', 'DSH WebServer 未注入：OIDC 登录后端不可用')
    const webServer = backend.ctx?.webServer
    const port = Number(webServer?.port)
    return {
      backend: 'web',
      paste: this.backendPaste === true,
      callbackBaseURL: backend.callbackBaseURL,
      callbackPath: backend.callbackPath,
      redirectURI: backend.redirectURI,
      webHost: typeof webServer?.host === 'string' ? webServer.host : null,
      webPort: Number.isInteger(port) ? port : null,
      protocol: typeof webServer?.protocol === 'string' ? webServer.protocol : null,
      publicBaseURL: backend.publicBaseURL ?? null,
    }
  }

  configuration() {
    return Promise.resolve({
      schemaVersion: 'dsh-oidc/v1alpha1',
      uiMode: this.uiMode,
      manageProductBrand: this.manageProductBrand,
      ...(this.configFile ? { configFile: { ...this.configFile, canOpen: typeof this.openConfigTarget === 'function' } } : {}),
      profiles: [...this.profiles.values()].map(publicProfile),
    })
  }

  async openConfiguration(target) {
    if (!['config', 'examples'].includes(target)) throw new Error('只能打开应用配置文件或示例目录。')
    if (!this.configFile || typeof this.openConfigTarget !== 'function') throw new Error('当前宿主不支持直接打开配置文件，请按配置路径手动打开。')
    try { await this.openConfigTarget(target) }
    catch { throw new Error('未能打开配置文件或示例目录，请重试或检查系统文件关联。') }
    return { opened: true }
  }

  notifyAccount(status, { force = false } = {}) {
    // A completed sign-in replaces authorization even when both sessions are
    // "connected". Consumers must reset work blocked by the previous session.
    if (force || this.accountStates.get(status.profileID) !== status.state) {
      this.accountStates.set(status.profileID, status.state)
      this.ctx.emit('oidc/accounts-changed', { profileID: status.profileID, state: status.state, ...(force ? { authorizationChanged: true } : {}) })
    }
    return status
  }
  async status(profileID) { return this.notifyAccount(await this.callBackend('status', profileID)) }
  resources(profileID) { return this.callBackend('resources', profileID) }
  // Host-only capability: deliberately absent from Remote markers and Typert.
  authorizedFetch(profileID, endpoint, init, authorization) {
    return this.callBackend('authorizedFetch', profileID, endpoint, init, authorization)
  }
  modelResourceFetch(profileID, relativePath, options) {
    return this.callBackend('modelResourceFetch', profileID, relativePath, options)
  }
  // Host-only identity reads (EduWork #248/#379): no tokens or raw claims, and like authorizedFetch
  // deliberately absent from Remote markers and Typert, so neither renderers nor the web client reach them.
  accountIdentity(profileID) { return this.callBackend('accountIdentity', profileID) }
  accountAuthorization(profileID) { return this.callBackend('accountAuthorization', profileID) }
  accountUserInfo(profileID) { return this.callBackend('accountUserInfo', profileID) }
  // Host-only: the current verified ID Token, for services that admit this
  // organization's members. Never relayed to a renderer.
  identityToken(profileID) {
    return this.callBackend('identityToken', profileID)
  }
  // Host-only readiness check for explicitly configured model-service adapters.
  modelAuthorization(profileID, expectedBaseURL) {
    return this.callBackend('modelAuthorization', profileID, expectedBaseURL)
  }
  async begin(profileID) {
    const result = await this.callBackend('begin', profileID)
    if (result.mode === 'completed') this.notifyAccount(result.status)
    return result
  }
  loginStatus(loginID) { return this.callBackend('loginStatus', loginID) }
  cancelLogin(loginID) { return this.callBackend('cancelLogin', loginID) }
  // 粘贴回调（无头 Runtime）：入参是用户从浏览器地址栏粘回的最终回调 URL，凭据只在 Host 里。
  async completeLogin(loginID, callbackURL) { return this.notifyAccount(await this.callBackend('completeLogin', loginID, callbackURL)) }
  async reconcile(profileID, options) { return this.notifyAccount(await this.callBackend('reconcile', profileID, options)) }
  async selectEnterpriseModel(profileID, options = {}) {
    const status = await this.callBackend('status', profileID)
    const profile = this.profiles.get(profileID)
    if (!profile?.provider || status.state !== 'connected' || !status.credentialReady) throw new Error('请先完成企业登录和模型凭据连接，再选择企业模型。')
    const defaults = this.ctx.get('agentDefaultModel')
    if (typeof defaults?.saveSelection !== 'function') throw new Error('已连接企业模型；当前宿主不支持自动选择，请从模型菜单中选择。')
    const original = defaults.currentSelection()
    if (options.onlyIfMissing === true) {
      const current = original
      if (current?.provider && current?.model) {
        try { await this.ctx.llm.resolveCallConfig(current); return { changed: false } }
        catch { /* The old edition's provider may no longer be assembled. */ }
      }
    }
    const models = await this.ctx.llm.listModels(profile.provider.id)
    for (const model of models) {
      let resolved
      try { resolved = await this.ctx.llm.resolveCallConfig({ provider: profile.provider.id, model: model.id }) }
      catch { continue }
      const selection = { provider: resolved.provider, model: resolved.model,
        ...(resolved.reasoningEffort === undefined ? {} : { reasoningEffort: String(resolved.reasoningEffort) }) }
      // A slow discovery must not overwrite a newer personal choice or finish
      // activation after the account has been signed out elsewhere.
      if (options.onlyIfMissing === true && JSON.stringify(defaults.currentSelection()) !== JSON.stringify(original)) return { changed: false }
      const latest = await this.callBackend('status', profileID)
      if (latest.state !== 'connected' || !latest.credentialReady) throw new Error('企业连接状态已变化，请重新检查连接后选择模型。')
      await defaults.saveSelection(selection)
      return { selection, changed: true }
    }
    throw new Error('企业登录已完成，但尚未找到可用模型。请刷新模型目录或联系服务管理员。')
  }
  /**
   * 写入迁移来的会话；返回值只有成功标记，任何情况下都不回显令牌。
   * 网关按 Typert 描述符的顺序逐个传参（profileID, session），不是传一个对象。
   */
  importSession(profileID, session) { return this.callBackend('importSession', profileID, session) }

  /** 把当前会话交给本机桌面连接器；失败一律折叠成不含凭据的结果。 */
  async migrateToRuntime(profileID) {
    try {
      const session = await this.callBackend('exportSession', profileID)
      const services = this.ctx.get('desktopServices')
      if (!services?.bridge?.baseURL) return { ok: false, outcome: 'desktop-unavailable' }
      const result = await services.request('/v1/connector/migrate', { kind: 'oidc', bundle: session }, 600000)
      return { ok: result?.ok === true, outcome: String(result?.outcome ?? 'unknown') }
    } catch (error) {
      return { ok: false, outcome: error?.code ?? 'failed' }
    }
  }
  async logout(profileID) { return this.notifyAccount(await this.callBackend('logout', profileID)) }
  async management() {
    const result = await this.callBackend('management')
    return this.configFile ? { ...result, capabilities: { ...result.capabilities, manageProfiles: false, manageModels: false } } : result
  }
  activate(profileID) { return this.callBackend('activate', profileID) }
  configure(profileID) { return this.callBackend('configure', profileID) }
  addCustom(baseURL) { return this.callBackend('addCustom', baseURL) }
  updateCustom(profileID, baseURL) { return this.callBackend('updateCustom', profileID, baseURL) }
  removeProfile(profileID) { return this.callBackend('removeProfile', profileID) }
  configureModels(profileID, modelMode, models) { return this.callBackend('configureModels', profileID, modelMode, models) }
  restart() { return this.callBackend('restart') }
}

for (const method of [
  'configuration', 'openConfiguration', 'status', 'resources', 'begin', 'loginStatus', 'cancelLogin', 'completeLogin', 'callbackInfo', 'reconcile', 'selectEnterpriseModel', 'logout', 'management',
  'activate', 'configure', 'addCustom', 'updateCustom', 'removeProfile', 'configureModels', 'restart', 'importSession', 'migrateToRuntime',
]) {
  Remote(method)(OidcAccountService.prototype[method], {
    kind: 'method', name: method, static: false, private: false,
    addInitializer(initializer) { remoteInitializers.push(initializer) },
  })
}

export default OidcAccountService
export { enterpriseProviderConfig, loadEnterpriseProfiles, normalizeEnterpriseProfile, publicProfile } from './profile.js'
export { WebOidcBackend } from './oidc.js'
export { DesktopOidcBackend } from './desktop-oidc.js'
export { PasteWebOidcBackend } from './paste-oidc.js'
export { EnterpriseModelTransforms } from './provider/transforms.js'
