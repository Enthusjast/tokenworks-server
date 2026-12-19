// 不回显地读一行（口令、粘贴的回调 URL），以及需要确认时的问答。
// stdin 不进 shell 历史；内容不写日志、不写状态文件。提示一律写 stderr，stdout 只留给结果。
import { createInterface } from 'node:readline'
import { failure } from './errors.mjs'

const policy = { noInput: false, stdinSecrets: false }

/**
 * 由命令入口按 argv 设一次：`--no-input` 禁止任何提问（要输入就以退出码 14 结束），
 * `--passphrase-stdin` 让口令从标准输入读。口令本身永远不进命令行参数。
 */
export function setInputPolicy({ noInput = false, stdinSecrets = false } = {}) {
  policy.noInput = noInput === true
  policy.stdinSecrets = stdinSecrets === true
}

/** 从标准输入读一行（提示写 stderr）：`--callback-url -` 这类不经过终端的输入用。 */
export function readLineFromStdin(question) {
  return readLine(`${question}（从标准输入读取）`).then(value => value.trim())
}

// 标准输入按需接一个 readline：每次读都新建的话，前一个接口关闭时会把已经缓冲的行一起丢掉，
// 重粘回调地址、连读两口令这类第二次读取就永远等不到；一直挂着不关的话，命令读完又被标准输入吊住不退出。
const stdinReader = { queue: [], waiting: [], ended: false, rl: null }

function attach() {
  const rl = createInterface({ input: process.stdin, terminal: false })
  stdinReader.rl = rl
  rl.on('line', line => {
    const next = stdinReader.waiting.shift()
    if (next === undefined) stdinReader.queue.push(line)
    else next(line)
    release()
  })
  rl.on('close', () => {
    // 接口是自己关的（release）还是输入真的结束了，看流本身。
    if (process.stdin.readableEnded) stdinReader.ended = true
    if (stdinReader.rl === rl) stdinReader.rl = null
    while (stdinReader.waiting.length > 0) stdinReader.waiting.shift()('')
  })
}

/** 没有人在等、也没有排队的行时关掉接口。 */
function release() {
  if (stdinReader.waiting.length > 0 || stdinReader.queue.length > 0 || stdinReader.rl === null) return
  stdinReader.rl.close()
}

function readLine(question) {
  return new Promise(resolve => {
    process.stderr.write(question)
    if (stdinReader.queue.length > 0) { resolve(stdinReader.queue.shift()); return }
    if (stdinReader.ended) { resolve(''); return }
    if (stdinReader.rl === null) attach()
    stdinReader.waiting.push(resolve)
  })
}

function readRaw(question) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin
    let value = ''
    const finish = (error) => {
      stdin.off('data', onData)
      stdin.setRawMode(false)
      stdin.pause()
      process.stderr.write('\n')
      if (error) reject(error)
      else resolve(value)
    }
    const onData = chunk => {
      for (const character of chunk) {
        if (character === '\r' || character === '\n') { finish(); return }
        if (character === '\u0003') { finish(failure('cancelled', '已取消')); return }
        if (character === '\u007f' || character === '\b') { value = value.slice(0, -1); continue }
        if (character >= ' ') value += character
      }
    }
    process.stderr.write(question)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    stdin.on('data', onData)
  })
}

/**
 * @param {string} question 提示语
 * @param {{allowEmpty?: boolean}} [options]
 * @returns {Promise<string>} 去掉首尾空白的输入
 */
export async function readSecret(question, { allowEmpty = false } = {}) {
  let answer
  if (policy.stdinSecrets) answer = (await readLine(`${question}（从标准输入读取）`)).trim()
  else if (policy.noInput) throw failure('needs-input', `需要输入：${question.trim()}（去掉 --no-input，或经标准输入提供）`)
  else answer = process.stdin.isTTY ? await readRaw(question) : (await readLine(question)).trim()
  if (!allowEmpty && answer.length === 0) throw failure('needs-input', '没有读到输入')
  return answer
}

/** 读两遍并核对（设置口令时用）；从标准输入读时只有一遍。 */
export async function readSecretTwice(question) {
  const first = await readSecret(question)
  if (policy.stdinSecrets) return first
  const second = await readSecret('再输入一遍：')
  if (first !== second) throw failure('mismatch', '两次输入不一致')
  return first
}

/** 需要确认时问一次：--yes 直接通过；--no-input 或读不到回答就以 needs-confirmation 结束。 */
export async function confirm(question, { yes = false } = {}) {
  if (yes === true) return true
  const shown = question.trim()
  if (policy.noInput) throw failure('needs-confirmation', `需要确认：${shown}（加 --yes）`)
  const answer = (await readLine(`${question}`)).trim()
  if (answer.length === 0) throw failure('needs-confirmation', `需要确认：${shown}（加 --yes）`)
  return /^y(es)?$/i.test(answer)
}
