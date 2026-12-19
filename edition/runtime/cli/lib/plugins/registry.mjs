// registry 元数据（计划 §11.1 第 1 步）：只认 registry 上的包名与精确版本。
// 路径、git、URL、版本范围与标签一律拒绝——安装的每一步都要能对着 registry 的声明核对。
import { failure } from '../errors.mjs'
import { redact } from '../redact.mjs'

/** npm 包名：小写、可以带一层 scope。 */
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
/** 精确的 semver（不带范围与标签）。 */
const EXACT_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/
/** sha512 的 SRI。 */
const SRI_SHA512 = /^sha512-[A-Za-z0-9+/]+={0,2}$/

export function isValidPackageName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 214 && PACKAGE_NAME.test(name) && !name.includes('..')
}

export function isExactSemver(version) {
  return typeof version === 'string' && EXACT_SEMVER.test(version)
}

/**
 * 解析 `<名字>[@<精确版本>]`。
 * @param {string} spec
 * @returns {{name: string, version: string|null}}
 */
export function parsePluginSpec(spec) {
  if (typeof spec !== 'string' || spec.length === 0) throw failure('usage', '用法：tokenworks plugin install <名字>[@<精确版本>]')
  if (/^[./~]/.test(spec) || spec.includes('\\') || spec.includes('#') || spec.includes('://') || /^[a-z][a-z0-9+.-]*:/i.test(spec) || spec.endsWith('.git')) {
    throw failure('invalid-spec', `只接受 registry 上的包名和精确版本（路径、git、URL 一律不装）：${spec}`)
  }
  const at = spec.lastIndexOf('@')
  const name = at > 0 ? spec.slice(0, at) : spec
  const version = at > 0 ? spec.slice(at + 1) : null
  if (!isValidPackageName(name)) throw failure('invalid-name', `不是合法的 npm 包名：${name}`)
  if (version !== null && !isExactSemver(version)) throw failure('invalid-version', `版本必须是精确的 semver（不接受范围与标签）：${version}`)
  return { name, version }
}

/** 去掉地址里的凭据：用户名口令与名字像凭据的查询参数一律涂掉，再走一遍通用涂改。 */
export function sanitizeUrl(value) {
  if (typeof value !== 'string' || value.length === 0) return null
  try {
    const url = new URL(value)
    if (url.username !== '' || url.password !== '') { url.username = ''; url.password = '' }
    for (const key of [...url.searchParams.keys()]) {
      if (/(token|auth|key|secret|password|signature|credential)/i.test(key)) url.searchParams.set(key, '***')
    }
    return redact(url.href)
  } catch { return redact(value) }
}

const text = value => (typeof value === 'string' && value.length > 0 ? value : null)

/**
 * 把 `pnpm view … --json` 的结果整理成安装要用的元数据；缺字段或对不上就拒绝。
 * @param {unknown} raw
 * @param {{name: string, version: string|null}} requested
 */
export function normalizeMetadata(raw, requested) {
  const meta = Array.isArray(raw) ? raw.at(-1) : raw
  if (meta === null || typeof meta !== 'object') throw failure('resolve-failed', `registry 没有返回 ${requested.name} 的元数据`)
  const name = meta.name
  const version = meta.version
  if (name !== requested.name) throw failure('resolve-failed', `registry 返回的包名对不上：${String(name)}`)
  if (!isExactSemver(version)) throw failure('resolve-failed', `registry 返回的版本不是精确的 semver：${String(version)}`)
  if (requested.version !== null && version !== requested.version) throw failure('resolve-failed', `registry 返回的版本对不上：要 ${requested.version}，得到 ${version}`)
  const tarball = meta.dist?.tarball
  if (typeof tarball !== 'string') throw failure('resolve-failed', `${name}@${version} 没有 dist.tarball`)
  let parsed
  try { parsed = new URL(tarball) } catch { parsed = null }
  if (parsed === null || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) {
    throw failure('resolve-failed', `${name}@${version} 的 dist.tarball 不是 http(s) 地址`)
  }
  const integrity = meta.dist?.integrity
  if (typeof integrity !== 'string' || !SRI_SHA512.test(integrity)) {
    throw failure('resolve-failed', `${name}@${version} 没有 sha512 的 dist.integrity：不装`)
  }
  const dependencies = meta.dependencies !== null && typeof meta.dependencies === 'object' && !Array.isArray(meta.dependencies)
    ? Object.fromEntries(Object.entries(meta.dependencies).filter(([key, value]) => typeof key === 'string' && typeof value === 'string'))
    : {}
  const repository = typeof meta.repository === 'string' ? meta.repository : text(meta.repository?.url)
  return {
    name,
    version,
    tarball,
    resolved: sanitizeUrl(tarball),
    registry: sanitizeUrl(`${parsed.protocol}//${parsed.host}`),
    integrity,
    dependencies,
    license: text(meta.license?.type ?? meta.license),
    repository: repository === null ? null : sanitizeUrl(repository),
  }
}

/**
 * 用自带的 pnpm 查 registry。
 * @param {{name: string, version: string|null}} request
 * @param {{pnpm: (argv: string[], options?: {cwd?: string}) => Promise<{code: number, stdout: string, stderr: string}>, cwd?: string}} deps
 */
export async function resolveFromRegistry(request, { pnpm, cwd }) {
  const spec = request.version === null ? request.name : `${request.name}@${request.version}`
  const result = await pnpm(['view', spec, '--json'], { cwd })
  if (result.code !== 0) {
    const reason = redact(String(result.stderr ?? '').trim().split('\n').filter(Boolean).at(-1) ?? `pnpm 退出码 ${result.code}`)
    throw failure('resolve-failed', `registry 上查不到 ${spec}：${reason}`)
  }
  let raw
  try { raw = JSON.parse(result.stdout) } catch { throw failure('resolve-failed', `registry 返回的元数据不是 JSON：${spec}`) }
  return normalizeMetadata(raw, request)
}
