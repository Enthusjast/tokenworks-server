// 学校相关的常量（审计 1215 R4）：地址、域名、登录档案名，此前散在各插件里各写一份。
// 插件按 ./campus.mjs 转一手引用（见本目录 README）。客户端代码经打包器构建，会把用到的常量打进 client.js。
// 这里的值和 edition/distribution.json 里的插件配置由 tools/test/shared-campus.test.mjs 核对一致，改一处忘了另一处时检查不通过。

/** 学校的统一身份与 AI 服务入口（OIDC、bootstrap、校园网检测都在这里）。 */
export const ID_ORIGIN = 'https://id.ustc.edu.cn'
/** 学校 OIDC 签发方。 */
export const OIDC_ISSUER = 'https://id.ustc.edu.cn/oidc'
/** ai-bootstrap 的接口前缀：bootstrap、report、usage、model-status、quota-reset、failure 都在它下面。 */
export const AI_API_URL = 'https://id.ustc.edu.cn/ai/api/v1'
/** 登录后下发网关地址、Key、模型列表的 ai-bootstrap 服务。 */
export const BOOTSTRAP_URL = 'https://id.ustc.edu.cn/ai/api/v1/bootstrap'
/** 校园网检测：nginx 按请求来源 IP 返回 {"campus":1} 或 {"campus":0}。 */
export const CAMPUS_CHECK_URL = 'https://id.ustc.edu.cn/doc/claude/netcheck'
/** iWAN 校园网隧道说明页。 */
export const IWAN_URL = 'https://mail.ustc.edu.cn/notice/iwan/'
/** 大模型公共服务平台（API Key、额度、授权）。 */
export const LLM_PLATFORM_URL = 'https://llm.ustc.edu.cn/'
/** 学校邮件服务器（IMAP、SMTP 与网页邮箱同一主机）。 */
export const MAIL_HOST = 'mail.ustc.edu.cn'
/** 换账号时即使邮件助手停用也要清除的凭据引用名。 */
export const MAIL_PASSWORD_REF = 'DSH_MAIL_ASSISTANT_PASSWORD'
/** 学校模型网关只认这个域名后缀下的主机。 */
export const GATEWAY_HOST_SUFFIX = '.ustc.edu.cn'
/** dsh-oidc 里学校登录档案的 id。 */
export const PROFILE_ID = 'ustc'
