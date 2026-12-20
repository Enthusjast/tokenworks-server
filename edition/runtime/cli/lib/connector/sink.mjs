// 凭据接收端：桌面端把学校登录的会话搬过来时，落到 Host 的第一个 OIDC profile 上。
//
// 不变量：接收端永远不抛错——失败一律折成 { ok:false, outcome }，由中枢记账；
// 凭据包本身不进日志、不进审计。
/**
 * @param {{callHost: (endpoint: string, args?: object) => Promise<unknown>}} options
 * @returns {(device: object, payload: {kind: string, bundle: object}) => Promise<{ok: boolean, outcome: string}>}
 */
export function createCredentialsSink({ callHost }) {
  return async (device, { kind, bundle } = {}) => {
    try {
      const configuration = await callHost('oidcAccounts/configuration', {})
      const profiles = Array.isArray(configuration?.profiles) ? configuration.profiles : []
      const profileID = profiles[0]?.id
      if (typeof profileID !== 'string' || profileID.length === 0) return { ok: false, outcome: 'no-profile' }
      await callHost('oidcAccounts/importSession', { profileID, session: bundle })
      return { ok: true, outcome: 'imported' }
    } catch (error) {
      const code = typeof error?.code === 'string' && error.code.length > 0 ? error.code : 'failed'
      return { ok: false, outcome: code }
    }
  }
}
