// 命令行参数解析：只用长选项与少数短选项；`plugin` 子命令原样转发，不解析。

export function usageError(message) {
  return Object.assign(new Error(message), { code: 'usage' })
}

/**
 * @param {string[]} args
 * @param {{booleans?: string[], strings?: string[], shorts?: Record<string, string>}} [spec]
 * @returns {Record<string, unknown> & {positional: string[]}}
 */
export function parseOptions(args, { booleans = [], strings = [], shorts = {} } = {}) {
  const options = { positional: [] }
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === '--') { options.positional.push(...args.slice(index + 1)); break }
    let name
    let inline
    if (arg.startsWith('--')) {
      const cut = arg.indexOf('=')
      name = cut < 0 ? arg.slice(2) : arg.slice(2, cut)
      inline = cut < 0 ? undefined : arg.slice(cut + 1)
    } else if (arg.startsWith('-') && arg.length > 1 && !/^-\d/.test(arg)) {
      name = shorts[arg.slice(1)]
      if (name === undefined) throw usageError(`不认识的选项 ${arg}`)
    } else {
      options.positional.push(arg)
      continue
    }
    if (booleans.includes(name)) {
      if (inline !== undefined) throw usageError(`--${name} 不接受值`)
      options[name] = true
      continue
    }
    if (strings.includes(name)) {
      const value = inline ?? args[++index]
      if (value === undefined) throw usageError(`--${name} 需要一个值`)
      options[name] = value
      continue
    }
    throw usageError(`不认识的选项 --${name}`)
  }
  return options
}

/**
 * 机器使用的命令：除自己的选项外还认 `--json`（等价于 `--output json`）。
 * @param {string[]} args
 * @param {{booleans?: string[], strings?: string[], shorts?: Record<string, string>}} [spec]
 * @returns {Record<string, unknown> & {positional: string[], json: boolean}}
 */
export function parseMachineOptions(args, spec = {}) {
  const options = parseOptions(args, {
    ...spec,
    booleans: [...new Set([...(spec.booleans ?? []), 'json'])],
    strings: [...new Set([...(spec.strings ?? []), 'output'])],
  })
  if (options.output !== undefined) {
    if (options.output !== 'json') throw usageError('--output 只支持 json')
    options.json = true
  }
  return options
}

/** 解析形如 `--timeout 30` 的秒数。 */
export function seconds(value, fallback) {
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) throw usageError('超时必须是正数（秒）')
  return parsed
}
