// 邮件助手的邮箱默认填学校邮箱：登录后，邮件助手的「邮箱地址」还空着时，
// 用登录信息里的 email 填上（教工 @ustc.edu.cn，学生 @mail.ustc.edu.cn）。
// 科大登录是纯身份条目，oidcAccounts.identityToken() 只对网关登录可用，
// 这里先试它，不可用时带访问令牌读 OIDC UserInfo（与 issuer 同源，authorizedFetch 允许）。
// 「允许 Agent 读取邮件」默认打开：用户自己没改过这个开关时补成 true，改过的不动。
// 服务器与端口：distribution.json 的补丁只影响新生成的 eduwork.jsonc，旧安装里留着空字符串
// （0.2.105 的上游设置页把整份配置写进了用户层），所以哪个服务器空着就由这里补上。用户只需输入客户端专用密码。
// 邮件助手那一行在本插件之后才激活，启动时 settings 里还没有它：每秒查一次，等它出现再补，最多等两分钟。
// 0.2.106 只在启动瞬间查一次，升级上来的用户服务器一直是空的，存了密码也连不上。
// 只填空值，不覆盖用户自己填的；ID Token 不落盘、不写日志。
// 这部分依赖登录与设置服务，缺了它们也不能连累发信确认（guard.js）：index.js 用可选注入，
// 只在 settings、oidcAccounts 都在时调 applyDefaults，出错也只影响这一部分。
// 0.3.3 前是单独的插件 tokenworks-mail-defaults，日志前缀沿用原名，方便对照旧日志。
import { OIDC_ISSUER, PROFILE_ID } from './campus.mjs'
import { MAIL_NS, PASSWORD_REF, SCHOOL_MAIL, SCHOOL_SERVERS, SERVER_GROUPS } from './school-mail.js'

/** applyDefaults 需要的服务：index.js 以可选注入等它们都在。 */
export const DEFAULTS_INJECT = ['settings', 'oidcAccounts']

export { MAIL_NS, PASSWORD_REF, SCHOOL_SERVERS }
export const WAIT_MS = 120_000
export const USERINFO_URL = `${OIDC_ISSUER}/userinfo`

export function schoolEmailOf(claims) {
  if (!claims || claims.email_verified === false || typeof claims.email !== 'string') return undefined
  const email = claims.email.trim().toLowerCase()
  return SCHOOL_MAIL.test(email) ? email : undefined
}

export function schoolEmail(token) {
  try { return schoolEmailOf(JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'))) } catch { return undefined }
}

export async function accountEmail(oidcAccounts, profileId, userinfoUrl = USERINFO_URL) {
  try { return schoolEmail((await oidcAccounts.identityToken(profileId))?.token) }
  catch (error) { if (error?.code !== 'oidc_identity_token_unavailable') throw error }
  const response = await oidcAccounts.authorizedFetch(profileId, userinfoUrl, { headers: { accept: 'application/json' } })
  if (!response.ok) { await response.body?.cancel?.().catch(() => {}); throw Object.assign(new Error('userinfo'), { code: `userinfo_${response.status}` }) }
  return schoolEmailOf(await response.json())
}

export const mailRow = settings => settings.describe().find(row => String(row.ns) === MAIL_NS)

/** 空着的服务器补成学校服务器（连同端口与加密方式）；用户填过的不动。 */
export function missingServers(value = {}) {
  const patch = {}
  for (const keys of SERVER_GROUPS) if (!String(value[keys[0]] ?? '').trim()) for (const key of keys) patch[key] = SCHOOL_SERVERS[key]
  return patch
}

export async function fillSchoolEmail({ settings, oidcAccounts }, profileId, { servers = false, userinfoUrl } = {}) {
  const form = mailRow(settings)
  if (!form) return false
  const value = form.value ?? {}
  const patch = servers ? missingServers(value) : {}
  if (servers && form.user?.readEnabled === undefined && value.readEnabled !== true) patch.readEnabled = true
  let failure
  if (!value.email) {
    try {
      const email = await accountEmail(oidcAccounts, profileId, userinfoUrl)
      if (email) patch.email = email
    } catch (error) { failure = error }
  }
  // 带上读到的 revision：期间用户改过设置就放弃这次填写。
  if (Object.keys(patch).length > 0) await settings.update(MAIL_NS, patch, form.revision)
  if (failure) throw failure
  return Object.keys(patch).length > 0
}

/**
 * 换了登录账号：授权码和邮箱地址属于上一个人，删掉授权码，邮箱地址换成当前账号的（取不到就清空）。
 * 读信默认开启且不需确认，不清的话后登录的人可以让智能体直接读前一个人的邮箱。
 */
export async function resetSchoolMail({ settings, oidcAccounts, credentials }, profileId, { userinfoUrl, logger } = {}) {
  await credentials?.unset(PASSWORD_REF)
  const form = mailRow(settings)
  if (!form) return
  let email = ''
  // 取不到新账号的邮箱也要把上一个人的地址清掉，所以只记一条日志、继续往下（不记邮箱和令牌）。
  try { email = (await accountEmail(oidcAccounts, profileId, userinfoUrl)) ?? '' } catch (error) {
    logger?.warn?.(`tokenworks-mail-defaults: 换账号后读不到新账号的邮箱，邮箱地址先清空：${error?.code ?? error?.name ?? 'error'}`)
  }
  if (String(form.value?.email ?? '') !== email) await settings.update(MAIL_NS, { email }, form.revision)
}

export function applyDefaults(ctx, config = {}) {
  const profileId = typeof config.profileId === 'string' && config.profileId ? config.profileId : PROFILE_ID
  const userinfoUrl = typeof config.userinfoUrl === 'string' && config.userinfoUrl ? config.userinfoUrl : USERINFO_URL
  const fill = options => fillSchoolEmail(ctx, profileId, { ...options, userinfoUrl }).catch(error => {
    ctx.logger.warn(`tokenworks-mail-defaults: 未能预填邮箱：${error?.code ?? error?.name ?? 'error'}`)
  })
  // 启动时补一次：已登录的用户不会再收到 connected 事件。邮件助手那一行出现前每秒再查一次。
  ctx.effect(() => {
    const started = Date.now()
    let timer
    const attempt = () => {
      timer = undefined
      if (mailRow(ctx.settings)) { void fill({ servers: true }); return }
      if (Date.now() - started < WAIT_MS) timer = setTimeout(attempt, 1000)
      else ctx.logger.warn('tokenworks-mail-defaults: 邮件助手未加载，未能预填服务器与邮箱')
    }
    attempt()
    return () => clearTimeout(timer)
  }, 'tokenworks-mail-defaults: startup fill')
  ctx.on('oidc/accounts-changed', event => {
    if (event?.profileID === profileId && event.state === 'connected') void fill({ servers: true })
  })
  ctx.on('tokenworks/account-switched', event => {
    if (event?.profileID !== profileId) return
    void resetSchoolMail({ settings: ctx.settings, oidcAccounts: ctx.oidcAccounts, credentials: ctx.get('credentials') }, profileId, { userinfoUrl, logger: ctx.logger })
      .catch(error => ctx.logger.warn(`tokenworks-mail-defaults: 换账号后未能清除邮箱授权码：${error?.code ?? error?.name ?? 'error'}`))
  })
}
