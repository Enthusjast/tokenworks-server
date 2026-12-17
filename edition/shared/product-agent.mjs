// 词元工坊的产品记号与版本（审计 1215 R4，合并了此前各插件各写一份的解析）。
// 桌面壳把 `TokenWorks/<app.getVersion()>` 写在环境变量 TOKENWORKS_USER_AGENT_PRODUCT（deepseek.patch），
// 各插件发给学校服务的 User-Agent 和报的版本只认这一个来源。旧底座的 EDUWORK_USER_AGENT_PRODUCT 不读。
//
// 统一后的行为（取各份里最严格的）：
//   - 产品记号须是「产品名/版本」：产品名以字母开头、最长 32 字符，版本只含 [0-9A-Za-z.+-]、最长 40 字符；
//     格式不对（含空格、括号等）就当没有，不把任意字符串带进请求头。
//   - 取版本时产品名还必须是 TokenWorks。
//   - 纯数字版本（中继只认 1.2.3）：取开头 1–4 段数字，后面只能跟 -… 或 +…（测试包 0.2.205-test.20261128.8 → 0.2.205）。

export const PRODUCT_NAME = 'TokenWorks'
export const PRODUCT_AGENT = /^[A-Za-z][A-Za-z0-9.-]{0,31}\/[0-9A-Za-z.+-]{1,40}$/
const NUMERIC = /^(\d{1,9}(?:\.\d{1,9}){0,3})(?:[-+].*)?$/

/**
 * 桌面壳设置的产品记号（`TokenWorks/<版本>`），用作 User-Agent；缺失或格式不对时为 undefined。
 * @param {Record<string, string | undefined>} [env]
 * @returns {string | undefined}
 */
export function productAgent(env = process.env) {
  const product = env.TOKENWORKS_USER_AGENT_PRODUCT
  return typeof product === 'string' && PRODUCT_AGENT.test(product) ? product : undefined
}

/**
 * 产品记号里的完整版本（含测试包后缀）；没有合格的 TokenWorks 记号时为 undefined。
 * @param {Record<string, string | undefined>} [env]
 * @returns {string | undefined}
 */
export function productVersion(env = process.env) {
  const product = productAgent(env)
  if (product === undefined) return undefined
  const slash = product.indexOf('/')
  return product.slice(0, slash) === PRODUCT_NAME ? product.slice(slash + 1) : undefined
}

/**
 * 版本开头的纯数字部分（1.2.3）；不是这种形式时为 undefined。
 * @param {unknown} version
 * @returns {string | undefined}
 */
export function numericVersion(version) {
  return typeof version === 'string' ? NUMERIC.exec(version)?.[1] : undefined
}
