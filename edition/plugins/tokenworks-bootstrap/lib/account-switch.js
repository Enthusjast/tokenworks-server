// 换账号提示：数据目录不按统一身份认证账号分开，同一个系统账户下后登录的人能看到前一个人的会话、记忆和设置。
//
// 本机只记上一次登录账号的加盐哈希（数据目录的 tokenworks-account.json，不存学工号）。登录后发现哈希变了：
// 发出 tokenworks/account-switched（微信和邮件助手分别处理解绑与邮箱地址更新），并在界面上提示一次，
// 由用户选择继续使用还是退出登录。认不出账号（网络失败等）时什么都不做，下次登录状态变化再查。

import { MAIL_PASSWORD_REF } from './campus.mjs'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { writeFileAtomicSync } from './atomic-write.mjs'

// 即使用户单独停用了邮件助手，切换账号时也不能留下前一位用户的授权码。
export async function notifyAccountSwitch(ctx, profileID) {
  let mailPasswordCleared = false
  try {
    const credentials = ctx.get?.('credentials')
    if (credentials) {
      await credentials.unset(MAIL_PASSWORD_REF)
      mailPasswordCleared = true
    }
  } catch {
    ctx.logger?.warn?.('tokenworks-bootstrap: 换账号未能清除邮箱授权码，邮件助手将再次尝试')
  }
  ctx.emit('tokenworks/account-switched', { profileID, mailPasswordCleared })
}

const HASH = /^[0-9a-f]{64}$/
const SALT = /^[0-9a-f]{32}$/

export function accountSwitchStore(file, log = {}) {
  return {
    load() {
      try {
        const value = JSON.parse(readFileSync(file, 'utf8'))
        if (!SALT.test(value?.salt) || !HASH.test(value?.account)) return null
        return { salt: value.salt, account: value.account, pending: value.pending === true }
      } catch { return null }
    },
    save(state) {
      try { writeFileAtomicSync(file, JSON.stringify(state) + '\n') }
      catch (error) { log.warn?.(`tokenworks-bootstrap: 无法记录登录账号：${error?.message ?? error}`); throw error }
    },
  }
}

const digest = (salt, subject) => createHash('sha256').update(`${salt}\n${subject}`).digest('hex')

/**
 * @param {{ store: { load(): object | null, save(state: object): void }, identify(): Promise<string | undefined>,
 *   onSwitch?(): void | Promise<void>, onChange?(): void, log?: object }} options
 *   identify 返回当前登录账号的稳定标识（OIDC sub）；取不到时返回 undefined 或抛出。
 */
export function createAccountSwitch({ store, identify, onSwitch, onChange, log = {} }) {
  let state = store.load()
  let flight = null
  const write = next => { store.save(next); state = next; onChange?.() }

  async function run() {
    let subject
    try { subject = await identify() } catch (error) {
      log.warn?.(`tokenworks-bootstrap: 未能确认登录账号：${error?.code ?? error?.name ?? 'unknown'}`)
      return false
    }
    if (typeof subject !== 'string' || subject === '') return false
    if (state === null) {
      // 第一次记录（新安装，或从没有这个功能的版本升级上来）：没有可比较的上一个账号，不提示。
      const salt = randomBytes(16).toString('hex')
      try { write({ salt, account: digest(salt, subject), pending: false }) } catch {}
      return true
    }
    const account = digest(state.salt, subject)
    if (account === state.account) return true
    try { write({ salt: state.salt, account, pending: true }) } catch { return true }
    log.info?.('tokenworks-bootstrap: 登录账号与上次不同，已提示并清理原账号的微信绑定与邮箱授权码')
    try { await onSwitch?.() } catch (error) { log.warn?.(`tokenworks-bootstrap: 换账号清理未完成：${error?.message ?? error}`) }
    return true
  }

  return {
    /** 登录成功后调用；同时只跑一个。认出了账号返回 true，没认出（稍后可再试）返回 false。 */
    check() {
      flight ??= run().finally(() => { flight = null })
      return flight
    },
    status: () => ({ switched: state?.pending === true }),
    /** 用户看过提示并选择继续使用。 */
    dismiss() {
      if (state?.pending === true) write({ ...state, pending: false })
      return { switched: false }
    },
  }
}

/** 用登录令牌向 OIDC UserInfo 取 sub。 */
export async function accountSubject(oidcAccounts, profileId, userinfoUrl) {
  const response = await oidcAccounts.authorizedFetch(profileId, userinfoUrl, { headers: { accept: 'application/json' }, cache: 'no-store' })
  if (!response.ok) { await response.body?.cancel?.().catch(() => {}); throw Object.assign(new Error('userinfo'), { code: `userinfo_${response.status}` }) }
  const sub = (await response.json())?.sub
  return typeof sub === 'string' && sub !== '' ? sub : undefined
}
