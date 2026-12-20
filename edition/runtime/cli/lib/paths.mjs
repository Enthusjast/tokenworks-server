// 安装布局与数据目录（docs/planning/TOKENWORKS-RUNTIME.md §4）。
// 一个 Runtime 属于一个系统用户：数据目录与桌面端（tokenworks-desktop-harness）分开。
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { failure } from './errors.mjs'

/** profile 名：不用 desktop（CLI 保留名，事实 6），语义上 Runtime 也不是桌面。 */
export const PROFILE_NAME = 'tokenworks'

/** 实例编号：一个 Runtime 属于一个系统用户；多实例的布局见 §4.1。 */
export const DEFAULT_INSTANCE_ID = 'default'

const INSTANCE_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/

/** 实例编号：环境变量或默认实例。编号要进目录名和单元名，所以只收小写字母、数字和连字符。 */
export function instanceIdOf(env = process.env) {
  const raw = typeof env.TOKENWORKS_INSTANCE === 'string' && env.TOKENWORKS_INSTANCE.length > 0 ? env.TOKENWORKS_INSTANCE : DEFAULT_INSTANCE_ID
  if (!INSTANCE_PATTERN.test(raw)) {
    throw failure('invalid-instance', `实例编号不合法：${raw}（只允许小写字母、数字和连字符，最长 32 个字符）`)
  }
  return raw
}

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
  const instanceId = instanceIdOf(env)
  const named = instanceId !== DEFAULT_INSTANCE_ID
  const explicitPrefix = typeof env.TOKENWORKS_PREFIX === 'string' && env.TOKENWORKS_PREFIX.length > 0
  const basePrefix = explicitPrefix ? path.resolve(env.TOKENWORKS_PREFIX) : path.join(homedir(), '.local', 'tokenworks')
  // 显式给的 TOKENWORKS_PREFIX 原样使用（控制面按实例给前缀）；否则非默认实例的版本目录在 instances/<编号> 下。
  const prefix = explicitPrefix || !named ? basePrefix : path.join(basePrefix, 'instances', instanceId)
  const current = path.join(prefix, 'current')
  let versionRoot = null
  try { versionRoot = realpathSync(current) } catch { versionRoot = null }
  const dataHome = path.join(xdg(env, 'XDG_DATA_HOME', ['.local', 'share']), 'tokenworks-runtime', ...(named ? [instanceId] : []))
  const stateHome = path.join(xdg(env, 'XDG_STATE_HOME', ['.local', 'state']), 'tokenworks-runtime', ...(named ? [instanceId] : []))
  const configHome = path.join(xdg(env, 'XDG_CONFIG_HOME', ['.config']), 'tokenworks')
  const runtimeTree = versionRoot === null ? null : path.join(versionRoot, 'runtime', 'dsh')
  const campusPackage = runtimeTree === null ? null : path.join(runtimeTree, 'node_modules', '@ustc', 'tokenworks-desktop')
  return {
    prefix,
    instanceId,
    current,
    versionRoot,
    dataHome,
    stateHome,
    configFile: named ? path.join(configHome, `${instanceId}.json`) : path.join(configHome, 'runtime.json'),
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
    connectorSocket: path.join(stateHome, 'connector.sock'),
    connectorDevicesFile: path.join(stateHome, 'connector-devices.json'),
  }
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
