// 校验一把已取到的 API Key，能用就返回去掉首尾空白后的值。
//
// 原来直接用 @deepseek-ai/dsh-llm 的 assertUsableApiKey。DSH 0.3.0 删掉了这个导出：判断逻辑挪到
// @deepseek-ai/dsh-credentials 的 normalizeApiKey，报错由各调用方自己写。静态 import 一个不存在的
// 导出会让整个 provider 模块加载失败，校园登录和模型路由随之失效。这里按 0.2.2-rc.5 的写法自带一份，
// 规则（可打印 ASCII、不含空格）和报错文案都与原来一致，新旧底座都能用。
// 报错里只写 Key 从哪里来，不带 Key 本身的任何部分。

const LEGAL_API_KEY = /^[\x21-\x7E]+$/

/** 与官方 dsh-llm 的 INVALID_CREDENTIAL_CODE 相同。 */
export const INVALID_CREDENTIAL_CODE = 'INVALID_CREDENTIAL'

/**
 * @param {string} raw 取到的 Key，原样。
 * @param {string} pkg 报错前缀（包名）。
 * @param {string} ref Key 的来源引用，写进报错，告诉用户去哪里改。
 * @param {new (message: string, code: string) => Error} LlmError 宿主的 LlmError 类。
 * @returns {string}
 */
export function assertUsableApiKey(raw, pkg, ref, LlmError) {
  const value = raw.trim()
  if (value.length > 0 && LEGAL_API_KEY.test(value)) return value
  throw new LlmError(
    value.length === 0
      ? `${pkg}: the API key resolved from ${ref} is blank; set ${ref} to the raw key`
        + ' (the web Models page writes it) or export it in the launching environment'
      : `${pkg}: the API key resolved from ${ref} contains characters no HTTP header can carry;`
        + ` set ${ref} to the raw key alone (the web Models page writes it)`,
    INVALID_CREDENTIAL_CODE,
  )
}
