// 安装布局与数据目录（docs/planning/TOKENWORKS-RUNTIME.md §4）。
// 一个 Runtime 属于一个系统用户：数据目录与桌面端（tokenworks-desktop-harness）分开。
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

/** profile 名：不用 desktop（CLI 保留名，事实 6），语义上 Runtime 也不是桌面。 */
export const PROFILE_NAME = 'tokenworks'

/** 实例编号：一个 Runtime 属于一个系统用户；多实例的布局见 §4.1。 */
export const DEFAULT_INSTANCE_ID = 'default'

/** 校园 profile 的 bundle 组成（事实 1、10）。 */
export const PROFILE_BUNDLES = Object.freeze(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@ustc/tokenworks-desktop'])

const xdg = (env, variable, fallback) => {
  const base = env[variable]
  return typeof base === 'string' && base.length > 0 ? path.resolve(base) : path.join(homedir(), ...fallback)
}

/**
 * 解析一个版本目录里的全部路径。
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {ReturnType<typeof resolve>} 布局；`versionRoot` 为 null 表示还没安装
 */
export function resolve(env = process.env) {
  const prefix = typeof env.TOKENWORKS_PREFIX === 'string' && env.TOKENWORKS_PREFIX.length > 0
    ? path.resolve(env.TOKENWORKS_PREFIX)
    : path.join(homedir(), '.local', 'tokenworks')
  const current = path.join(prefix, 'current')
  let versionRoot = null
  try { versionRoot = realpathSync(current) } catch { versionRoot = null }
  const dataHome = path.join(xdg(env, 'XDG_DATA_HOME', ['.local', 'share']), 'tokenworks-runtime')
  const stateHome = path.join(xdg(env, 'XDG_STATE_HOME', ['.local', 'state']), 'tokenworks-runtime')
  const configHome = path.join(xdg(env, 'XDG_CONFIG_HOME', ['.config']), 'tokenworks')
  const runtimeTree = versionRoot === null ? null : path.join(versionRoot, 'runtime', 'dsh')
  const campusPackage = runtimeTree === null ? null : path.join(runtimeTree, 'node_modules', '@ustc', 'tokenworks-desktop')
  return {
    prefix,
    instanceId: DEFAULT_INSTANCE_ID,
    current,
    versionRoot,
    dataHome,
    stateHome,
    configFile: path.join(configHome, 'runtime.json'),
    runtimeTree,
    campusPackage,
    node: versionRoot === null ? null : path.join(versionRoot, 'runtime', 'node', 'bin', 'node'),
    supervisorBin: versionRoot === null ? null : path.join(versionRoot, 'bin', 'supervisor.mjs'),
    dshBin: runtimeTree === null ? null : path.join(runtimeTree, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
    dshPackage: runtimeTree === null ? null : path.join(runtimeTree, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
    policyFile: campusPackage === null ? null : path.join(campusPackage, 'distribution-policy.json'),
    runtimePatch: versionRoot === null ? null : path.join(versionRoot, 'share', 'runtime.patch.yml'),
    manifestFile: versionRoot === null ? null : path.join(versionRoot, 'share', 'manifest.json'),
    buildFile: versionRoot === null ? null : path.join(versionRoot, 'share', 'build.json'),
    primaryRuntime: versionRoot === null ? null : path.join(versionRoot, 'runtime', 'primary-runtime'),
    mediaBrowser: versionRoot === null ? null : path.join(versionRoot, 'media-browser', 'chrome-linux64', 'chrome'),
    stateFile: path.join(stateHome, 'runtime.json'),
    logFile: path.join(stateHome, 'runtime.log'),
    updateFile: path.join(stateHome, 'update.json'),
    profileDir: path.join(dataHome, 'profiles', PROFILE_NAME),
    // Runtime API（/runtime/v1）：本地通道、令牌、run 记录与审计都在 stateHome（0700）下，
    // 只有给 run 用的工作区落在 dataHome。
    apiDir: path.join(stateHome, 'api'),
    apiSocket: path.join(stateHome, 'api.sock'),
    apiTokensFile: path.join(stateHome, 'api-tokens.json'),
    apiRunsDir: path.join(stateHome, 'api', 'runs'),
    apiAuditFile: path.join(stateHome, 'api', 'audit.jsonl'),
    apiWorkspacesDir: path.join(dataHome, 'api-workspaces'),
  }
}

/** 显式安装的离线浏览器与媒体依赖成对指定。未安装时让插件发现系统浏览器或准备校验过的缓存。 */
export function mediaEnvironment(runtimeTree, standaloneBrowser) {
  const root = path.join(runtimeTree, 'node_modules/@eduwork/dsh-artifact-services')
  const bundled = path.join(root, 'media/browser/chrome-linux64/chrome')
  const browser = existsSync(bundled) ? bundled : standaloneBrowser
  if (!browser || !existsSync(browser)) return {}
  return { DSH_MEDIA_NODE_ENV: root, DSH_MEDIA_BROWSER: browser }
}

/** 布局里必须存在的文件（doctor 与 start 的前置检查）。 */
export function requiredFiles(layout) {
  return [
    ['监督进程入口', layout.supervisorBin],
    ['DSH 启动器', layout.dshBin],
    ['校园包', layout.campusPackage],
    ['停用清单', layout.policyFile],
    ['Runtime 覆盖层', layout.runtimePatch],
    ['构建信息', layout.buildFile],
  ]
}
