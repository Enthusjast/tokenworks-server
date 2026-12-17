// 日志里的凭据涂改：启动行里的进程 token、连接 cookie 都不能进日志（§8.4）。
const TOKEN = /([?&]token=)[^&\s"'<>]+/g
const COOKIE = /(dsh-auth-[A-Za-z0-9_-]+=)[^;\s"']+/g

/** 把一行输出里的 token 与签名 cookie 涂成星号。 */
export function redact(line) {
  return String(line).replace(TOKEN, '$1***').replace(COOKIE, '$1***')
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
