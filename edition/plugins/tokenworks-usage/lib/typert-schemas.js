// 宿主和客户端共用的 Typert 参数与结果描述。
import { z } from 'zod'
import { MAX_WINDOWS } from './upstream.js'

const pkg = '@ustc/tokenworks-usage'
const codec = (name, schema) => ({ mode: 'strict', create() { return this.schema }, typeSymbol: `${pkg}#${name}`, schema })
const limit = z.object({ known: z.boolean(), unlimited: z.boolean(), value: z.number().nullable() }).strict()
const window = z.object({
  duration: z.string(), limit: z.number(), windowSpend: z.number().nullable(),
  usedKnown: z.boolean(), remaining: z.number().nullable(), usedPercent: z.number().nullable(),
  resetAt: z.string().nullable(), scope: z.enum(['key', 'user']),
}).strict()
export const result = codec('UsageSnapshot', z.object({
  ready: z.boolean(), state: z.enum(['idle', 'ok', 'error']), error: z.string().nullable(),
  fetchedAt: z.string().nullable(), notice: z.string().nullable(), alias: z.string().nullable(), blocked: z.boolean(),
  windows: z.array(window).max(MAX_WINDOWS),
  limits: z.object({ rpm: limit, parallel: limit, tpm: limit }).strict(),
}).strict())
const resetStatus = z.object({
  visible: z.boolean(), available: z.boolean(), reason: z.string().max(64).nullable(), message: z.string().max(200).nullable(),
  remainingToday: z.number().int().nullable(), remainingWeek: z.number().int().nullable(), weeklyLimit: z.number().int().nullable(),
  nextAvailableAt: z.string().max(64).nullable(), windowResetAt: z.string().max(64).nullable(),
}).strict()
const resetStatusResult = codec('QuotaResetStatus', resetStatus)
const resetResult = codec('QuotaResetResult', z.object({
  result: z.string().max(64), message: z.string().max(200), status: resetStatus,
}).strict())
const parameter = (name, schema) => ({ name, wire: name, source: 'json', codec: codec(name, schema) })
export const descriptors = [
  ['snapshot', [parameter('request', z.string().max(2048))], result],
  ['resetStatus', [parameter('request', z.string().max(2048))], resetStatusResult],
  ['resetQuota', [parameter('request', z.string().max(2048))], resetResult],
].map(([method, parameters, result]) => ({
  id: `${pkg}#tokenworksUsage/${method}`, service: 'tokenworksUsage', namespace: 'tokenworksUsage',
  method, parameters, result, invocation: { kind: 'direct' },
  sourceLocation: { file: 'lib/index.js', line: 1, column: 1 },
}))
