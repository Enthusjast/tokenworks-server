// 这台电脑的词元工坊版本：手机「电脑详情」显示它，中继按它做电脑的最低版本检查（relay.md §12 set-min-version）。
// 桌面壳把「产品/版本」写在 TOKENWORKS_USER_AGENT_PRODUCT（deepseek.patch，与 bootstrap 请求的 User-Agent 同一来源），
// 解析在 edition/shared/product-agent.mjs。中继只认纯数字版本（1.2.3），所以测试包的 0.2.205-test.20261128.8 取 0.2.205。
// 读不到时是 0.0.0。TOKENWORKS_PRODUCT_VERSION 只给开发和测试用，优先于产品记号。
import { numericVersion, productAgent, productVersion as fullVersion } from './product-agent.mjs'

/** @param {Record<string, string | undefined>} env */
export function productVersion(env = process.env) {
  return numericVersion(env.TOKENWORKS_PRODUCT_VERSION) ?? numericVersion(fullVersion(env)) ?? '0.0.0'
}

// 发往签发方的 User-Agent：与 tokenworks-bootstrap 的 productHeaders 同一来源、同一格式检查。
// ai-bootstrap 按它认客户端版本（remote_host_min_version），不带就按低版本处理、不下发 remote（2026-11-30 实测）。
// 只含公开的产品名和版本；格式不对就不带。
export { productAgent }
