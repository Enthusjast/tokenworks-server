/**
 * dsh-oidc 对每个登录档案第一次读到状态时也发 `oidc/accounts-changed`（它记的旧状态是空的），
 * 并不代表换了人。启动时学校配置往往已经用当前登录拉好，这时撤下重拉只会让用户多等几秒、
 * 期间发的消息看到“正在获取学校模型配置”。
 *
 * 只有这一种情况不重置：本档案的第一条事件、状态是 connected、不是刚完成的登录
 * （authorizationChanged），且配置已就绪或正在拉取（拉取用的就是当前登录）。
 * 其余情况（退出、换号、重新登录、配置还没拿到）照旧重置。换人由 account-switch 另行核对。
 */
export function createAccountEventFilter() {
  const seen = new Set()
  return (event, refresher) => {
    const first = !seen.has(event.profileID)
    seen.add(event.profileID)
    if (!first || event.state !== 'connected' || event.authorizationChanged) return true
    return !(refresher?.state === 'ready' || refresher?.flight)
  }
}
