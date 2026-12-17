import { z } from 'zod'
const pkg = '@ustc/tokenworks-models'
const codec = (name, schema) => ({ mode: 'strict', create() { return this.schema }, typeSymbol: `${pkg}#${name}`, schema })
const count = z.number().int().positive().nullable()
const row = z.object({
  id: z.string(), name: z.string(), description: z.string().nullable(), details: z.string().nullable(), badge: z.string().nullable(),
  capabilities: z.object({ tools: z.boolean(), reasoning: z.boolean(), vision: z.boolean() }).strict(),
  reasoningEfforts: z.array(z.string()), defaultReasoningEffort: z.string().nullable(),
  contextWindow: count, maxOutputTokens: count, minimumContext: count, effectiveContext: count,
  savedContext: count, adjustable: z.boolean(), overrideApplied: z.boolean(),
  // 平台检测的状态（healthy 正常 / unhealthy 拥塞 / unknown），没有就是 null
  status: z.object({ state: z.enum(['healthy', 'unhealthy', 'unknown']), checkedAt: z.string().max(64) }).strict().nullable(),
}).strict()
// personal：是否在用个人模型（tokenworks-bootstrap 的个人模型状态），读不到时为 false。
export const result = codec('ModelInformation', z.object({ provider: z.string(), ready: z.boolean(), personal: z.boolean(), issue: z.string().nullable(), preferencesError: z.string().nullable(),
  banner: z.object({ text: z.string(), url: z.string().nullable(), background: z.string().nullable(), color: z.string().nullable() }).strict().nullable(), models: z.array(row),
  imageModels: z.array(z.object({ id: z.string(), name: z.string(), sizes: z.array(z.string()) }).strict()) }).strict())
const parameter = (name, schema) => ({ name, wire: name, source: 'json', codec: codec(name, schema) })
export const descriptors = [
  ['list', []],
  ['setContext', [parameter('modelID', z.string().min(1).max(256)), parameter('value', z.number().int().min(1024).max(10_000_000).nullable())]],
].map(([method, parameters]) => ({ id: `${pkg}#tokenworksModels/${method}`, service: 'tokenworksModels', namespace: 'tokenworksModels', method, parameters, result,
  invocation: { kind: 'direct' }, sourceLocation: { file: 'lib/index.js', line: 1, column: 1 } }))
