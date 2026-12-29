// 桌面壳给后台设了 NODE_USE_SYSTEM_CA=1，好让杀毒软件和单位代理装进系统的根证书生效。
// 但在 Windows 上，Node 会把系统缓存的中间证书也当成受信证书。缓存里只有网站的中间证书、没有它的上级时，
// OpenSSL 选中这张中间证书后只在受信证书里继续找上级，不再看网站发来的证书链，
// 于是报 UNABLE_TO_GET_ISSUER_CERT，拉不到学校配置（议题 67）。这里去掉这类找不到根的中间证书。
import tls from 'node:tls'
import { X509Certificate } from 'node:crypto'

const parse = pem => { try { return new X509Certificate(pem) } catch { return undefined } }

/** 返回 pems 里能一路接到自签名根证书的那些。解析不了的保留，交给 OpenSSL 处理。 */
export function withoutDanglingIntermediates(pems) {
  const rows = pems.map(pem => ({ pem, cert: parse(pem) }))
  const anchored = new Map() // 主题 → 已经接到根的证书
  const anchor = cert => { anchored.set(cert.subject, [...anchored.get(cert.subject) ?? [], cert]) }
  const kept = new Set()
  let waiting = []
  for (const row of rows) {
    if (row.cert === undefined) kept.add(row.pem)
    else if (row.cert.subject === row.cert.issuer) { kept.add(row.pem); anchor(row.cert) }
    else waiting.push(row)
  }
  for (let before = -1; waiting.length !== before;) {
    before = waiting.length
    waiting = waiting.filter(({ pem, cert }) => {
      if (!(anchored.get(cert.issuer) ?? []).some(issuer => cert.checkIssued(issuer))) return true
      kept.add(pem); anchor(cert)
      return false
    })
  }
  return pems.filter(pem => kept.has(pem))
}

/** 对整个后台进程生效，返回去掉的张数。用户自己把 NODE_USE_SYSTEM_CA 设成别的值时不改动。 */
export function repairSystemCertificates({ env = process.env, api = tls, log } = {}) {
  if (env.NODE_USE_SYSTEM_CA !== '1' || typeof api.setDefaultCACertificates !== 'function') return 0
  try {
    const all = api.getCACertificates('default')
    const kept = withoutDanglingIntermediates(all)
    if (kept.length === all.length) return 0
    api.setDefaultCACertificates(kept)
    return all.length - kept.length
  } catch (error) {
    log?.warn?.(`tokenworks-bootstrap: 整理系统证书失败，沿用原来的：${error instanceof Error ? error.message : String(error)}`)
    return 0
  }
}
