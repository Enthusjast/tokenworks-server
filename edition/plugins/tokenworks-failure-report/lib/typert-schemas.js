// 宿主和客户端共用的 Typert 参数与结果描述。
import { z } from 'zod'

const pkg = '@ustc/tokenworks-failure-report'
const codec = (name, schema) => ({ mode: 'strict', create() { return this.schema }, typeSymbol: `${pkg}#${name}`, schema })
const preview = codec('FailurePreview', z.object({
  ready: z.boolean(), submittedId: z.string().max(32).nullable(), message: z.string().max(200).nullable(),
  bytes: z.number().int(), eventCount: z.number().int(), truncated: z.boolean(),
  // request：出问题的那次请求（eventCount 是消息条数）；turn：按会话日志整理的这一轮（eventCount 是事件条数）。
  kind: z.enum(['request', 'turn']).optional(),
  // 将提交的记录原文（缩进排版），供用户在弹窗里核对；请求不超过 960 KB，这一轮不超过 256 KB，排版后会变大。
  content: z.string().max(4 * 1024 * 1024),
  // 一次性提交凭据，绑定这次预览的内容；提交时原样带回。
  token: z.string().max(64).nullable(),
}).strict())
const submit = codec('FailureSubmit', z.object({
  ok: z.boolean(), id: z.string().max(32).nullable(), message: z.string().max(200).nullable(),
}).strict())
// 这一轮是否在学校模型平台上失败（用户自己的服务商失败时界面不显示按钮）。
const reportable = codec('FailureReportable', z.object({ reportable: z.boolean() }).strict())
const parameter = (name, schema) => ({ name, wire: name, source: 'json', codec: codec(name, schema) })
export const descriptors = [
  ['preview', [parameter('request', z.string().max(1024))], preview],
  ['submit', [parameter('request', z.string().max(1024))], submit],
  ['reportable', [parameter('request', z.string().max(1024))], reportable],
].map(([method, parameters, result]) => ({
  id: `${pkg}#tokenworksFailure/${method}`, service: 'tokenworksFailure', namespace: 'tokenworksFailure',
  method, parameters, result, invocation: { kind: 'direct' },
  sourceLocation: { file: 'lib/index.js', line: 1, column: 1 },
}))
