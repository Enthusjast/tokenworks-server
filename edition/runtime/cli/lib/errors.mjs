// 退出码与统一的错误格式（§9.2、§9.3）。
//
// 命令抛带 code 的错误，入口（cli.mjs）按这里映射成退出码，并在 --json 时输出统一格式：
//   { "ok": false, "error": { "code": "...", "message": "...", "retryable": false, "details": {} } }
export const EXIT = Object.freeze({
  ok: 0,
  failed: 1,
  /** 未运行或资源不存在 */
  notFound: 2,
  /** 已运行或状态冲突 */
  conflict: 3,
  /** update --check 发现新版本 */
  updateAvailable: 10,
  /** 更新源过期 */
  sourceExpired: 11,
  /** 更新签名无效 */
  signatureInvalid: 12,
  /** 环境不满足 */
  environment: 13,
  /** 需要交互确认 */
  needsConfirmation: 14,
})

/**
 * @param {string} code 稳定的错误码（机器按它分支）
 * @param {string} message 给人看的说明
 * @param {{retryable?: boolean, details?: object, exit?: number}} [options] exit 只给不在表里的特殊情形
 */
export function failure(code, message, { retryable = false, details, exit } = {}) {
  return Object.assign(new Error(message), {
    code, retryable,
    ...(details === undefined ? {} : { details }),
    ...(exit === undefined ? {} : { exit }),
  })
}

const EXIT_BY_CODE = Object.freeze({
  'not-installed': EXIT.notFound,
  'not-running': EXIT.notFound,
  'not-ready': EXIT.notFound,
  'no-profile': EXIT.notFound,
  'no-such-version': EXIT.notFound,
  'no-such-component': EXIT.notFound,
  'already-running': EXIT.conflict,
  locked: EXIT.conflict,
  'data-newer': EXIT.conflict,
  'version-blocked': EXIT.conflict,
  'confirm-already-configured': EXIT.conflict,
  // 更新源：过期单独一码；签名、密钥与清单本身不可信都算签名无效；版本回退是状态冲突。
  'update-available': EXIT.updateAvailable,
  expired: EXIT.sourceExpired,
  'invalid-signature': EXIT.signatureInvalid,
  'invalid-key': EXIT.signatureInvalid,
  'invalid-manifest': EXIT.signatureInvalid,
  'invalid-artifact': EXIT.signatureInvalid,
  'invalid-url': EXIT.signatureInvalid,
  'invalid-source': EXIT.signatureInvalid,
  'invalid-channel': EXIT.signatureInvalid,
  'invalid-version': EXIT.signatureInvalid,
  'invalid-expiry': EXIT.signatureInvalid,
  'untrusted-artifact': EXIT.signatureInvalid,
  'wrong-edition': EXIT.signatureInvalid,
  'prerelease-on-stable': EXIT.signatureInvalid,
  'oversized-manifest': EXIT.signatureInvalid,
  rollback: EXIT.conflict,
  'invalid-config': EXIT.environment,
  'port-in-use': EXIT.environment,
  'orphan-runtime': EXIT.environment,
  'insecure-listener': EXIT.environment,
  'migration-failed': EXIT.environment,
  environment: EXIT.environment,
  'needs-confirmation': EXIT.needsConfirmation,
  'needs-input': EXIT.needsConfirmation,
})

/** 错误 → 退出码；没登记的错误码按一般失败。 */
export function exitCodeOf(error) {
  if (Number.isInteger(error?.exit)) return error.exit
  return EXIT_BY_CODE[error?.code] ?? EXIT.failed
}

/** 统一的错误文档；message 是给人看的说明，其余字段给机器。 */
export function errorDocument(error) {
  return {
    ok: false,
    error: {
      code: typeof error?.code === 'string' ? error.code : 'failed',
      message: error?.message ?? String(error),
      retryable: error?.retryable === true,
      details: error?.details ?? {},
    },
  }
}
