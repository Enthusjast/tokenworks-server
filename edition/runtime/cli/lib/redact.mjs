// 日志与输出里的凭据涂改：启动行里的进程 token、连接 cookie、OIDC 授权码、访问令牌、口令都不能进日志（§8.4）。
const QUERY = /([?&](?:token|access_token|id_token|refresh_token|code)=)[^&\s"'<>]+/g
const COOKIE = /((?:dsh-auth|host-authentication)[A-Za-z0-9_-]*=)[^;\s"']+/g
const AUTHORIZATION = /(authorization\s*:\s*(?:bearer|basic)\s+)[^\s"']+/gi
const SET_COOKIE = /(set-cookie\s*:\s*[^=\s]+=)[^;\r\n]+/gi
const COOKIE_HEADER = /(\bcookie\s*:\s*)[^\r\n]+/gi
const JSON_FIELD = /("(?:token|access_token|id_token|refresh_token|code|passphrase|client_secret|authorization)"\s*:\s*")[^"]*(")/g

/** 把一行输出里的凭据涂成星号。 */
export function redact(line) {
  return String(line)
    .replace(QUERY, '$1***')
    .replace(COOKIE, '$1***')
    .replace(AUTHORIZATION, '$1***')
    .replace(SET_COOKIE, '$1***')
    .replace(COOKIE_HEADER, '$1***')
    .replace(JSON_FIELD, '$1***$2')
}

/** 从一行输出里找带 token 的启动地址；找不到返回 undefined。 */
export function findLaunchURL(line) {
  for (const match of String(line).match(/\bhttps?:\/\/[^\s"'<>]+/g) ?? []) {
    try {
      const url = new URL(match)
      if (url.searchParams.has('token')) return url
    } catch { /* 不是地址，继续找。 */ }
  }
  return undefined
}

/** 启动地址里的进程 token。 */
export function tokenOf(launchURL) {
  if (typeof launchURL !== 'string') return undefined
  try { return new URL(launchURL).searchParams.get('token') ?? undefined } catch { return undefined }
}

/** 去掉启动地址里的 token（默认输出用）。 */
export function withoutToken(launchURL) {
  if (typeof launchURL !== 'string') return undefined
  try {
    const url = new URL(launchURL)
    url.searchParams.delete('token')
    return url.href
  } catch { return undefined }
}
