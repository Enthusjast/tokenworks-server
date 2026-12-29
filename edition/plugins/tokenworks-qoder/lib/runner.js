// Qoder 运行方式的接口。插件只依赖这里的约定，将来换成 ACP 时另写一个实现即可。
//
// QoderRunner.run(task, { signal, onProgress }) => Promise<{ answer: string }>
//   task        用户确认过的原文，一字不改地发送
//   signal      取消信号。中止后要等子进程退出再结束
//   onProgress  (stage: 'starting' | 'working' | 'answering') => void
//   失败时抛 QoderError。Qoder 的原始报错和 stderr 可能含敏感内容，不放进错误里。

// 学校模型会把原因转告用户，所以每条都写明用户能做什么。
const NEXT = 'Continue without Qoder: answer the user yourself, and say in one short sentence why Qoder was not used and what they can do.'

const MESSAGES = {
  not_installed: 'The Qoder CLI could not be started. The user can install or repair it, then open Plugins → Qoder or type /qoder on.',
  not_signed_in: 'The Qoder sign-in has expired. The user can open Plugins → Qoder, or type /qoder on, to sign in again.',
  no_credits: 'The user\'s Qoder credits or usage limit are used up. They can claim shared USTC credits at https://tokenworks.ustc.edu.cn/qoder/ or check their Qoder account.',
  offline: 'Qoder could not be reached. The network may be down, or the service may be unavailable. The user can try again later.',
  timed_out: 'Qoder did not answer within the time limit. The user can try again with a shorter question.',
  cancelled: 'The Qoder call was stopped.',
  refused: 'Qoder refused this content.',
  not_isolated: 'Qoder started with tools or MCP servers that should be off, so the call was stopped.',
  too_large: 'Qoder returned too much output.',
  busy: 'Another Qoder question is still running. The user can wait for it or stop it.',
  failed: 'Qoder failed without a known reason. The user can try again.',
}

export class QoderError extends Error {
  constructor(code, detail) {
    super(`${MESSAGES[code]}${detail ? ` (${detail})` : ''} ${NEXT}`)
    this.name = 'QoderError'
    this.code = code
  }
}

// 错误码见 https://docs.qoder.cn/cli/sdk/errors 。只按错误码分类，不解析报错文字。
export function errorFromCode(code) {
  const n = Number(code)
  if (n === 105) return new QoderError('not_signed_in')
  if ([110, 113, 114, 115, 116, 117, 118, 119, 122].includes(n)) return new QoderError('no_credits')
  if ([500, 10500, 10605].includes(n)) return new QoderError('offline')
  if (n === 10408) return new QoderError('timed_out')
  if (n === 406) return new QoderError('refused')
  return new QoderError('failed', Number.isSafeInteger(n) && code !== null && code !== '' ? `Qoder error ${n}` : undefined)
}
