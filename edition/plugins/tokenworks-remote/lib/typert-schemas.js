// 设置页调用的宿主方法（写法同 tokenworks-models）。参数严格校验，结果是给本插件自己的界面用的状态对象。
import { z } from 'zod'
const pkg = '@ustc/tokenworks-remote'
const codec = (name, schema) => ({ mode: 'strict', create() { return this.schema }, typeSymbol: `${pkg}#${name}`, schema })
const parameter = (name, schema) => ({ name, wire: name, source: 'json', codec: codec(name, schema) })
/** 可以省略的字段：调用方不传时网关不校验这一项。 */
const optional = (name, schema) => ({ ...parameter(name, schema), acceptsUndefined: true })
const result = codec('RemoteState', z.unknown())
const id = z.string().min(1).max(128)
const passphrase = z.string().min(1).max(512)
const index = z.number().int().min(1).max(1024)
export const descriptors = [
  ['offered', []],
  ['status', []],
  ['setChannel', [parameter('channel', z.enum(['app', 'wechat', 'off']))]],
  ['decideEnrollment', [parameter('deviceId', id), parameter('allow', z.boolean())]],
  ['removeDevice', [parameter('deviceId', id)]],
  ['removeAllDevices', []],
  ['resetIdentity', []],
  ['clearEnrollBlock', []],
  ['sameNameHosts', [parameter('name', z.string().max(256))]],
  ['rename', [parameter('name', z.string().min(1).max(256))]],
  ['workspaces', []],
  ['setWorkspaceOpen', [parameter('workspaceId', id), parameter('open', z.boolean())]],
  // 无头 Runtime 的 owner 口令确认（docs/planning/TOKENWORKS-RUNTIME.md §10.2）。首次设置不经 RPC。
  ['ownerConfirmations', []],
  ['confirmOwnerAction', [parameter('id', id), parameter('passphrase', passphrase)]],
  ['cancelOwnerAction', [parameter('id', id)]],
  ['rotateOwnerPassphrase', [parameter('current', passphrase), parameter('next', passphrase)]],
  // 统一确认中心（计划 §10.4）：待确认清单按序号处理；口令只在这一刻用，不存。
  ['pending', []],
  ['confirmPending', [parameter('index', index), optional('passphrase', passphrase)]],
  ['cancelPending', [parameter('index', index)]],
  ['events', [optional('since', z.number().int().min(0))]],
  // 无人值守审批（计划 §10.5）：提权审批的「允许」必须带 owner 口令。
  ['approvals', []],
  ['answerApproval', [parameter('id', id), parameter('decision', z.enum(['allow-once', 'reject'])), optional('passphrase', passphrase)]],
  // 不带条目的一次性 owner 口令核对（插件安装等动作的 owner 确认）。
  ['verifyOwnerPassphrase', [parameter('passphrase', passphrase)]],
].map(([method, parameters]) => ({ id: `${pkg}#tokenworksRemote/${method}`, service: 'tokenworksRemote', namespace: 'tokenworksRemote', method, parameters, result,
  invocation: { kind: 'direct' }, sourceLocation: { file: 'lib/index.js', line: 1, column: 1 } }))
