// “插件 → Antigravity”页面可调用的宿主方法定义。返回值仅含状态、能力声明、模型与额度，不含账号或凭据。
import { z } from 'zod'

export const PACKAGE = '@ustc/tokenworks-antigravity-pilot'
export const METHODS = ['status', 'signIn', 'signInWithTerminal', 'agree', 'turnOff', 'refreshModels', 'setModel', 'quota', 'installCli']
const codec = (name, schema) => ({ mode: 'strict', create() { return this.schema }, typeSymbol: `${PACKAGE}#${name}`, schema })
const parameter = (name, schema) => ({ name, wire: name, source: 'json', codec: codec(name, schema) })
const PARAMETERS = {
  setModel: [parameter('id', z.string().min(1).max(200)), parameter('enabled', z.boolean()), parameter('agreed', z.boolean())],
}
const result = codec('AntigravityState', z.unknown())

export const descriptors = METHODS.map(method => ({
  id: `${PACKAGE}#tokenworksAntigravity/${method}`,
  service: 'tokenworksAntigravity',
  namespace: 'tokenworksAntigravity',
  method,
  parameters: PARAMETERS[method] ?? [],
  result,
  invocation: { kind: 'direct' },
  sourceLocation: { file: 'lib/index.js', line: 1, column: 1 },
}))
