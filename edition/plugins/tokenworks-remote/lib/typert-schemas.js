// 设置页调用的宿主方法（写法同 tokenworks-models）。参数严格校验，结果是给本插件自己的界面用的状态对象。
import { z } from 'zod'
const pkg = '@ustc/tokenworks-remote'
const codec = (name, schema) => ({ mode: 'strict', create() { return this.schema }, typeSymbol: `${pkg}#${name}`, schema })
const parameter = (name, schema) => ({ name, wire: name, source: 'json', codec: codec(name, schema) })
const result = codec('RemoteState', z.unknown())
const id = z.string().min(1).max(128)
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
].map(([method, parameters]) => ({ id: `${pkg}#tokenworksRemote/${method}`, service: 'tokenworksRemote', namespace: 'tokenworksRemote', method, parameters, result,
  invocation: { kind: 'direct' }, sourceLocation: { file: 'lib/index.js', line: 1, column: 1 } }))
