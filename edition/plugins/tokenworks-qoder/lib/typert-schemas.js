// “插件 → Qoder”页面和对话里的用量提示能调用的宿主方法。返回值只有状态、模型和用量，不含账号或凭据。
import { z } from 'zod'

export const PACKAGE = '@ustc/tokenworks-qoder-pilot'
export const METHODS = ['status', 'signIn', 'signInWithTerminal', 'turnOff', 'refreshModels', 'setModel', 'sessionUsage', 'quota', 'setContext', 'installCli', 'cancelInstall', 'removeCli']
const codec = (name, schema) => ({ mode: 'strict', create() { return this.schema }, typeSymbol: `${PACKAGE}#${name}`, schema })
const parameter = (name, schema) => ({ name, wire: name, source: 'json', codec: codec(name, schema) })
const PARAMETERS = {
  setModel: [parameter('id', z.string().min(1).max(200)), parameter('enabled', z.boolean()), parameter('agreed', z.boolean())],
  sessionUsage: [parameter('sessionId', z.string().min(1).max(256))],
  quota: [parameter('fresh', z.boolean())],
  setContext: [parameter('id', z.string().min(1).max(200)), parameter('size', z.number())],
}
const result = codec('QoderState', z.unknown())
export const descriptors = METHODS.map(method => ({
  id: `${PACKAGE}#tokenworksQoder/${method}`, service: 'tokenworksQoder', namespace: 'tokenworksQoder', method, parameters: PARAMETERS[method] ?? [], result,
  invocation: { kind: 'direct' }, sourceLocation: { file: 'lib/index.js', line: 1, column: 1 },
}))
