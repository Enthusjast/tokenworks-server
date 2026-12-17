// 启动进度页结束后，学校登录层要等配置和账号状态返回才出现，中间会先露出未登录的首页和官方品牌。
// 这层遮盖与进度页同色，进度页在时不显示（:has），由登录流程在知道结果后撤掉；超时也会撤掉，不会卡住界面。
export const COVER_ID = 'dsh-oidc-signin-cover'
const STYLE = `#${COVER_ID}{position:fixed;inset:0;z-index:9999;background:var(--dsw-alias-bg-base,Canvas)}`
  + `body:has([data-dsh-boot]) #${COVER_ID}{display:none}`

/** 装上遮盖，返回撤掉它的函数（可重复调用）。没有 document 时什么都不做。 */
export function installSigninCover(doc = globalThis.document, { timeout = 15000, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (!doc?.head || !doc.body) return () => {}
  const style = doc.createElement('style')
  style.textContent = STYLE
  const cover = doc.createElement('div')
  cover.id = COVER_ID
  cover.setAttribute('aria-hidden', 'true')
  doc.head.append(style)
  doc.body.append(cover)
  let released = false
  const release = () => {
    if (released) return
    released = true
    clearTimer(timer)
    cover.remove()
    style.remove()
  }
  const timer = setTimer(release, timeout)
  return release
}
