// “插件 → Codex”页面可调用的宿主方法定义。返回值仅含状态与模型，不含账号或凭据。
import { z } from 'zod'

export const PACKAGE = '@ustc/tokenworks-codex'
export const METHODS = ['status', 'signIn', 'signInWithTerminal', 'turnOff', 'refreshModels', 'setModel', 'quota', 'installCli']
const codec = (name, schema) => ({ mode: 'strict', create() { return this.schema }, typeSymbol: `${PACKAGE}#${name}`, schema })
const parameter = (name, schema) => ({ name, wire: name, source: 'json', codec: codec(name, schema) })
const PARAMETERS = {
  setModel: [parameter('id', z.string().min(1).max(200)), parameter('enabled', z.boolean()), parameter('agreed', z.boolean())],
}
const result = codec('CodexState', z.unknown())

export const descriptors = METHODS.map(method => ({
  id: `${PACKAGE}#tokenworksCodex/${method}`,
  service: 'tokenworksCodex',
  namespace: 'tokenworksCodex',
  method,
  parameters: PARAMETERS[method] ?? [],
  result,
  invocation: { kind: 'direct' },
  sourceLocation: { file: 'lib/index.js', line: 1, column: 1 },
}))
