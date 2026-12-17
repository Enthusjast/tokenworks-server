// 系统凭据存储（Electron safeStorage）给 Host 用：只加解密一小段字节（手机远程的包装密钥，MOBILE-BRIDGE.md §9.2）。
// macOS 用钥匙串、Windows 用 DPAPI、Linux 用 Secret Service；Linux 上没有密钥环时 Electron 会退回明文（basic_text），
// 那种情况算不可用。只经本包的回环 bridge 调用，不接受任何别的来源。
const MAX_BYTES = 4096

function decode(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > Math.ceil(MAX_BYTES / 3) * 4 + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw Error('Base64 data required')
  }
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length === 0 || bytes.length > MAX_BYTES || bytes.toString('base64') !== value) throw Error('Base64 data required')
  return bytes
}

/** 请求体只能是 {data: base64}。 */
export function validateSecureData(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1) throw Error('Data required')
  return { data: decode(body.data) }
}

export function createSecureStorage({ safeStorage, platform = process.platform }) {
  const backend = () => {
    try { return platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function' ? safeStorage.getSelectedStorageBackend() : 'system' } catch { return 'unknown' }
  }
  const available = () => {
    try {
      if (!safeStorage.isEncryptionAvailable()) return false
      const selected = backend()
      return selected !== 'basic_text' && selected !== 'unknown'
    } catch { return false }
  }
  const require = () => { if (!available()) throw Error('System credential storage is unavailable') }
  return {
    status: () => ({ available: available(), backend: backend() }),
    encrypt: ({ data }) => { require(); return { data: safeStorage.encryptString(data.toString('base64')).toString('base64') } },
    decrypt: ({ data }) => { require(); return { data: safeStorage.decryptString(data) } },
  }
}
