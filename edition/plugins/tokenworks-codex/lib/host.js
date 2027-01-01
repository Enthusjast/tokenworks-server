// Codex 插件宿主核心逻辑（无 @deepseek-ai/* 直接依赖，便于纯 Node 离线单测）。
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PilotError, readQuota, run } from './acp.js'
import { startBrowserLogin } from './browser-login.js'
import { createInstaller } from './installer.js'
import { PROVIDER, createCodexModels } from './llm.js'
import { createModels } from './models.js'
import { register } from './plugin.js'
import { formatQuotaNoteLines, parseQuotaSnapshot } from './quota.js'
import { createSignIn, defaultCodexHome, findAdapter, findCodexCli, installCommandFor } from './sign-in.js'

export async function loadAcpSdk(home = homedir()) {
  try {
    return await import('@agentclientprotocol/sdk')
  } catch {
    const fallback = join(home, '.tw-codex-tools', 'node_modules', '@agentclientprotocol', 'sdk', 'dist', 'v1', 'stable', 'acp.js')
    return import(pathToFileURL(fallback).href)
  }
}

export function launch(subprocess, { executable, cwd, env, fail }) {
  // 宿主会合并父环境。显式清空继承项，避免把宿主凭据、代理和 Node 启动参数交给 CLI。
  const clean = Object.fromEntries(Object.keys(process.env).map(key => [key, undefined]))
  if (process.platform === 'win32') {
    Object.assign(clean, {
      SystemRoot: process.env.SystemRoot,
      ...(process.env.ComSpec ? { ComSpec: process.env.ComSpec } : {}),
      ...(process.env.PATHEXT ? { PATHEXT: process.env.PATHEXT } : {}),
      USERPROFILE: cwd,
    })
  }
  const child = subprocess.spawn({
    argv: [process.execPath, executable], cwd, graceMs: 2000,
    env: { ...clean, ...env, TMP: cwd, TEMP: cwd, ELECTRON_RUN_AS_NODE: '1' },
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 1024 } },
  })
  child.stdin.on('error', () => fail('adapter_exited'))
  child.done.then(() => fail('adapter_exited'), () => fail('adapter_start_failed'))
  return {
    stdin: child.stdin, stdout: child.stdout,
    exited: child.done.then(() => {}, () => {}),
    async stop() {
      child.stdin.end()
      child.terminate()
      await child.waitForExit(AbortSignal.timeout(6000)).catch(() => false)
    },
  }
}

export function applyPlugin(ctx, config, {
  root = join(homedir(), '.tokenworks-codex-plugin'),
  codexHome = defaultCodexHome(),
  Adapter = Object,
  loadSdk = () => loadAcpSdk(),
  loginOptions = {},
  platform = process.platform,
  findCli = findCodexCli,
} = {}) {
  const models = createModels(root)
  const signIn = createSignIn(root, codexHome)
  const installer = createInstaller({ subprocess: ctx.subprocess })
  const adapterPath = () => findAdapter(config?.executable) || installer.adapterPath()
  const codexCliPath = () => findCli()
  const doLaunch = options => launch(ctx.subprocess, options)

  let signing = null
  let browser = null
  let signInEpoch = 0
  let verifyController = null
  let signInFailed = false
  let refreshing = false
  let refreshFailed = false
  let latestQuota = null
  let quotaAt = 0
  let readingQuota = null
  let llmService = ctx.llm
  let unlist
  let shownNote = ''

  function applyQuotaUpdate(raw) {
    if (!raw) return
    if (raw.exhausted === true && !Array.isArray(raw.pools)) {
      latestQuota = { ...(latestQuota ?? { status: 'ok', pools: [] }), exhausted: true }
      quotaChanged()
      return
    }
    const parsed = parseQuotaSnapshot(raw)
    if (parsed.status === 'ok') {
      latestQuota = parsed
      quotaAt = Date.now()
      quotaChanged()
    }
  }

  function quotaChanged() {
    const key = JSON.stringify(formatQuotaNoteLines(latestQuota))
    if (key === shownNote || !unlist) return
    shownNote = key
    const remove = unlist
    unlist = undefined
    remove()
    listModels(false)
    if (unlist) ctx.emit?.('llm/models-updated', PROVIDER)
  }

  function fetchQuota(signal) {
    if (!models.connected() || !signIn.done()) return Promise.resolve({ status: 'unavailable', exhausted: false, pools: [] })
    const executable = adapterPath()
    if (!executable) return Promise.resolve({ status: 'unavailable', exhausted: false, pools: [] })
    return readingQuota ??= (async () => {
      try {
        const sdk = await loadSdk()
        const raw = await readQuota({ sdk, launch: doLaunch, executable, home: codexHome, signal })
        const parsed = parseQuotaSnapshot(raw)
        if (parsed.status === 'ok') {
          latestQuota = parsed
          quotaAt = Date.now()
          quotaChanged()
        }
        return parsed
      } catch (err) {
        if (err instanceof PilotError && err.message === 'login_required') {
          await signIn.expire()
          modelsChanged()
        }
        return { status: 'unavailable', exhausted: false, pools: [] }
      }
    })().finally(() => { readingQuota = null })
  }

  function refreshQuotaBackground(fresh = false) {
    if (!unlist || !models.agreed() || !signIn.done()) return Promise.resolve()
    if (!fresh && latestQuota && Date.now() - quotaAt < 30_000) return Promise.resolve()
    return fetchQuota().catch(() => {})
  }

  const llm = createCodexModels({
    loadSdk,
    launch: doLaunch,
    executable: adapterPath,
    home: codexHome,
    models,
    Base: Adapter,
    providerNote: () => ({ lines: formatQuotaNoteLines(latestQuota) }),
    isQuotaExhausted: () => latestQuota?.exhausted === true,
    onQuota: applyQuotaUpdate,
    onTurn: () => { void refreshQuotaBackground(true) },
    onSignedOut: () => { void signIn.expire().then(() => modelsChanged()) },
  })

  function listModels(triggerQuota = true) {
    const wanted = Boolean(llmService?.registerAdapter) && signIn.done() && models.agreed() && models.enabled().length > 0
    if (wanted && !unlist) {
      shownNote = JSON.stringify(formatQuotaNoteLines(latestQuota))
      unlist = llmService.registerAdapter([PROVIDER], llm.adapter)
      if (triggerQuota) void refreshQuotaBackground(false)
    } else if (!wanted && unlist) {
      const remove = unlist
      unlist = undefined
      remove()
    }
  }

  function modelsChanged() {
    syncTool()
    const before = unlist
    listModels()
    if (unlist && unlist === before) ctx.emit?.('llm/models-updated', PROVIDER)
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['llm'], scope => {
      llmService = scope.llm
      listModels()
      scope.effect?.(() => () => {
        if (unlist) { const remove = unlist; unlist = undefined; remove() }
        llmService = undefined
      }, 'tokenworks-codex: model list')
      scope.on?.('agent/status', ({ agent, status }) => {
        const sid = agent?.session?.id
        if (!sid) return
        const isSub = agent?.session?.header?.origin === 'subagent'
        if (isSub) llm.markSubagent(sid)
        if (status === 'idle') void (isSub ? llm.forget(sid) : llm.idle(sid))
      })
      scope.on?.('session/disposed', session => { if (session?.id) void llm.forget(session.id) })
    })
  } else {
    listModels()
  }

  let hideTool
  function syncTool() {
    const ready = signIn.done() && models.connected()
    if (ready && !hideTool && ctx.tools?.register) {
      hideTool = register(ctx, async ({ text, signal }) => {
        if (latestQuota?.exhausted === true) throw new PilotError('quota_exhausted')
        const executable = adapterPath()
        if (!executable) throw new PilotError('not_installed')
        const sdk = await loadSdk()
        const selectedModel = models.enabled()[0]?.id
        return run({
          sdk, executable, text, signal, home: codexHome, model: selectedModel,
          launch: doLaunch,
        })
      })
    } else if (!ready && hideTool) {
      const dispose = hideTool
      hideTool = undefined
      dispose()
    }
  }
  syncTool()

  function currentStatus() {
    const installed = Boolean(adapterPath())
    const signedIn = signIn.done()
    const expired = signIn.expired()
    let state = 'off'
    if (!installed) state = 'missing'
    else if (signing && !signedIn) state = 'signing'
    else if (signedIn) state = 'on'
    else if (expired) state = 'expired'
    return {
      state,
      installed,
      signedIn,
      agreed: models.agreed(),
      refreshing,
      refreshFailed,
      signInFailed,
      terminal: false,
      install: installer.state(),
      installCommand: installCommandFor(platform),
      via: state === 'signing' ? signing?.via : undefined,
      link: state === 'signing' && signing?.via === 'browser' && Boolean(signing.opened || browser?.link()),
      command: state === 'signing' ? signing?.command : undefined,
      openedInTerminal: state === 'signing' ? Boolean(signing?.openedInTerminal) : false,
      models: models.all(),
    }
  }

  async function refreshModelsInternal(signal, epoch) {
    refreshing = true
    refreshFailed = false
    try {
      const rows = await llm.discover(signal)
      if (epoch !== undefined && epoch !== signInEpoch) return currentStatus()
      await models.replace(rows)
      if (epoch !== undefined && epoch !== signInEpoch) return currentStatus()
      modelsChanged()
      return currentStatus()
    } catch (err) {
      refreshFailed = true
      throw err
    } finally {
      refreshing = false
    }
  }

  function invalidateSignIn() {
    signInEpoch += 1
    if (verifyController) {
      verifyController.abort()
      verifyController = null
    }
  }

  async function stopBrowser() {
    const active = browser
    browser = null
    if (active) {
      await active.stop().catch(() => {})
      await active.settled?.catch(() => {})
    }
  }

  async function openLink(link) {
    const shell = ctx.get?.('desktopServices')
    if (shell?.openExternal) {
      try {
        const result = await shell.openExternal(link)
        return result !== false
      } catch {
        return false
      }
    }
    if (platform === 'win32') return false
    try {
      const child = ctx.subprocess.spawn({
        argv: [platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', link],
        cwd: root,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: { maxBytes: 1024 } },
        graceMs: 1_000,
        signal: AbortSignal.timeout(10_000),
      })
      child.stdout?.resume?.()
      return (await child.done).exitCode === 0
    } catch {
      return false
    }
  }

  async function startTerminalSignIn(expectedEpoch) {
    let epoch = expectedEpoch
    if (epoch === undefined) {
      invalidateSignIn()
      epoch = signInEpoch
    }
    if (epoch !== signInEpoch) return currentStatus()
    signInFailed = false
    await stopBrowser()
    if (epoch !== signInEpoch) return currentStatus()
    const cli = codexCliPath()
    if (!cli) {
      signing = {
        via: 'terminal',
        command: `CODEX_HOME="${codexHome}" "$HOME/.tw-codex-tools/node_modules/.bin/codex" login`,
        openedInTerminal: false,
      }
      return currentStatus()
    }
    const script = await signIn.prepare(cli)
    if (!script || epoch !== signInEpoch) {
      await signIn.removeScript(script)
      return currentStatus()
    }
    const openedInTerminal = await signIn.openInTerminal(script, platform)
    if (epoch !== signInEpoch) {
      await signIn.removeScript(script)
      return currentStatus()
    }
    signing = { via: 'terminal', command: signIn.command(script), openedInTerminal }
    return currentStatus()
  }

  async function startBrowserSignIn() {
    // 仅对主动登录的 WebUI 返回 CLI 已校验的链接，不通过 status 广播。
    const web = ctx.get?.('profileContext')?.name === 'tokenworks'
    const existingLink = browser?.link()
    if (existingLink) {
      if (web) return { ...currentStatus(), loginURL: existingLink }
      const epoch = signInEpoch
      const opened = await openLink(existingLink)
      if (epoch !== signInEpoch) return currentStatus()
      if (!opened) return startTerminalSignIn()
      if (signing?.via === 'browser') signing.opened = true
      return currentStatus()
    }
    invalidateSignIn()
    const epoch = signInEpoch
    signInFailed = false
    await stopBrowser()
    if (epoch !== signInEpoch) return currentStatus()
    const cli = codexCliPath()
    if (!cli) return startTerminalSignIn()
    let openFailed = false
    const login = startBrowserLogin({
      subprocess: ctx.subprocess,
      codexCliPath: cli,
      codexHome,
      platform,
      onLink: link => {
        if (web) return
        void openLink(link).then(opened => {
          if (browser !== login || epoch !== signInEpoch) return
          if (opened) {
            if (signing?.via === 'browser') signing.opened = true
          } else {
            openFailed = true
            void startTerminalSignIn().catch(() => { signing = null })
          }
        })
      },
      ...loginOptions,
    })
    browser = login
    signing = { via: 'browser', opened: false }
    let waiting = true
    login.settled = login.done.then(async result => {
      if (browser !== login || epoch !== signInEpoch) return 'stopped'
      browser = null
      if (openFailed) return 'fallback_handled'
      if (result === 'ok') {
        // 退出码 0 后必须复核真实登录态（discover 模型），防止假阳性或关闭后旧请求回写已登录标记。
        const controller = new AbortController()
        verifyController = controller
        try {
          await refreshModelsInternal(controller.signal, epoch)
          if (epoch !== signInEpoch) return 'stopped'
          const committed = await signIn.complete(() => epoch === signInEpoch)
          if (!committed || epoch !== signInEpoch) return 'stopped'
          signing = null
          signInFailed = false
          modelsChanged()
        } catch {
          if (epoch === signInEpoch) {
            signing = null
            signInFailed = true
          }
        } finally {
          if (verifyController === controller) verifyController = null
        }
      } else if (result === 'unavailable') {
        if (!waiting && epoch === signInEpoch) await startTerminalSignIn().catch(() => { signing = null })
      } else if (epoch === signInEpoch) {
        signing = null
        if (result === 'failed') signInFailed = true
      }
      return result
    })
    if (await login.ready) {
      const result = await login.settled
      if (result === 'unavailable' && epoch === signInEpoch) return startTerminalSignIn()
      return currentStatus()
    }
    waiting = false
    if (web && browser === login && epoch === signInEpoch && login.link()) return { ...currentStatus(), loginURL: login.link() }
    return currentStatus()
  }

  return {
    adapter: llm.adapter,
    state() {
      // 终端登录在外部写入完成标记，页面轮询时同步旁问，无需先启用模型。
      if (signing && signIn.done()) {
        signing = null
        modelsChanged()
      }
      return currentStatus()
    },
    async signIn(signal) {
      if (!adapterPath()) return currentStatus()
      if (browser?.link()) return startBrowserSignIn()
      invalidateSignIn()
      const epoch = signInEpoch
      signInFailed = false
      await models.connect()
      if (epoch !== signInEpoch) return currentStatus()
      try {
        await refreshModelsInternal(signal, epoch)
        if (epoch !== signInEpoch) return currentStatus()
        const committed = await signIn.complete(() => epoch === signInEpoch)
        if (!committed || epoch !== signInEpoch) return currentStatus()
        signing = null
        signInFailed = false
        modelsChanged()
        return currentStatus()
      } catch (err) {
        if (epoch !== signInEpoch) return currentStatus()
        if (err instanceof PilotError && err.message === 'login_required') {
          return startBrowserSignIn()
        }
        throw err
      }
    },
    async signInWithTerminal() {
      if (!adapterPath()) return currentStatus()
      invalidateSignIn()
      const epoch = signInEpoch
      signInFailed = false
      await models.connect()
      if (epoch !== signInEpoch) return currentStatus()
      return startTerminalSignIn(epoch)
    },
    async refreshModels(signal) {
      if (!models.connected() || !signIn.done()) return currentStatus()
      return refreshModelsInternal(signal)
    },
    async setModel(id, enabled, agreed) {
      if (!signIn.done() || !models.connected() || !models.all().some(row => row.id === id)) return currentStatus()
      if (enabled && agreed !== true && !models.agreed()) return currentStatus()
      await models.set(id, Boolean(enabled))
      if (!enabled) await llm.stopModel(id)
      modelsChanged()
      return currentStatus()
    },
    async quota(signal) {
      return fetchQuota(signal)
    },
    async install() {
      installer.start()
      return currentStatus()
    },
    async turnOff() {
      invalidateSignIn()
      signing = null
      signInFailed = false
      latestQuota = null
      quotaAt = 0
      await stopBrowser()
      await installer.stop()
      await llm.stopAll()
      await signIn.clear()
      await models.forget()
      await models.settled()
      modelsChanged()
      return currentStatus()
    },
    async dispose() {
      if (hideTool) { const dispose = hideTool; hideTool = undefined; dispose() }
      if (unlist) { const remove = unlist; unlist = undefined; remove() }
      invalidateSignIn()
      signing = null
      signInFailed = false
      await stopBrowser()
      await installer.stop()
      await llm.stopAll()
      await signIn.settled()
      await models.settled()
    },
  }
}

export function apply(ctx, config) {
  return applyPlugin(ctx, config, { Adapter: Object })
}
