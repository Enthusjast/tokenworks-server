// 新底座的应用身份，由构建变量 TOKENWORKS_IDENTITY 选择，与官方补丁中的 scripts/tokenworks-identity.mjs 一致。
// release 沿用旧版的应用 ID 和名称，覆盖安装旧版；未设置时是内部测试用的 development。
import { readFileSync } from 'node:fs'

const IDENTITIES = {
  release: { appId: 'cn.edu.ustc.tokenworks', productName: '词元工坊', executable: 'tokenworks-desktop' },
  nightly: { appId: 'cn.edu.ustc.tokenworks.nightly', productName: '词元工坊（每夜构建版）', executable: 'tokenworks-desktop-nightly' },
  development: { appId: 'cn.edu.ustc.tokenworks.dev', productName: '词元工坊（开发）', executable: 'tokenworks-desktop-dev' },
}

export function desktopIdentity(env = process.env) {
  const name = env.TOKENWORKS_IDENTITY ?? 'development'
  if (!Object.hasOwn(IDENTITIES, name)) throw Error('TOKENWORKS_IDENTITY must be development, nightly or release')
  return IDENTITIES[name]
}

export function desktopUpdateConfig(channel, env = process.env) {
  const stable = JSON.parse(readFileSync(new URL('../../edition/publisher/desktop-updates.json', import.meta.url), 'utf8'))
  if (channel === 'stable') return stable
  const publicKey = env.TOKENWORKS_NIGHTLY_PUBLIC_KEY?.trim() ?? ''
  const raw = Buffer.from(publicKey, 'base64')
  if (channel !== 'nightly' || raw.length !== 32 || raw.toString('base64') !== publicKey || publicKey === stable.publicKey) {
    throw Error('nightly 需要独立的 Ed25519 公钥 TOKENWORKS_NIGHTLY_PUBLIC_KEY')
  }
  // nightly 有自己的密钥，不接受正式版的备用公钥。
  const { backupPublicKey: _stableOnly, ...shared } = stable
  return { ...shared, distribution: 'tokenworks-desktop-nightly', publicKey }
}

export function nightlyBuildVersion(productVersion, env = process.env) {
  const date = new Date(env.CI_PIPELINE_CREATED_AT).toISOString().slice(0, 10).replaceAll('-', '')
  const sequence = env.CI_PIPELINE_IID
  if (!/^0\.(?:2\.2\d\d|3\.[1-9]\d*)$/.test(productVersion) || !/^[1-9]\d*$/.test(sequence ?? '')) throw Error('Invalid nightly version inputs')
  return `${productVersion}-nightly.${date}.${sequence}`
}
