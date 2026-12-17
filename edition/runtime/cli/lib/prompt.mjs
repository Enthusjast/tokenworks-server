// 不回显地读一行（口令、粘贴的回调 URL）。stdin 不进 shell 历史；内容不写日志、不写状态文件。
import { createInterface } from 'node:readline'

/**
 * @param {string} question 提示语
 * @param {{allowEmpty?: boolean}} [options]
 * @returns {Promise<string>} 去掉首尾空白的输入
 */
export async function readSecret(question, { allowEmpty = false } = {}) {
  const stdin = process.stdin
  const answer = stdin.isTTY ? await readRaw(question) : (await readLine(question)).trim()
  if (!allowEmpty && answer.length === 0) throw Object.assign(new Error('没有输入'), { code: 'empty-input' })
  return answer
}

function readLine(question) {
  return new Promise((resolve, reject) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr })
    process.stderr.write(question)
    rl.once('line', line => { rl.close(); resolve(line) })
    rl.once('close', () => resolve(''))
    rl.once('error', reject)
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
      process.stdout.write('\n')
      if (error) reject(error)
      else resolve(value)
    }
    const onData = chunk => {
      for (const character of chunk) {
        if (character === '\r' || character === '\n') { finish(); return }
        if (character === '\u0003') { finish(Object.assign(new Error('已取消'), { code: 'cancelled' })); return }
        if (character === '\u007f' || character === '\b') { value = value.slice(0, -1); continue }
        if (character >= ' ') value += character
      }
    }
    process.stdout.write(question)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    stdin.on('data', onData)
  })
}

/** 读两遍并核对（设置口令时用）。 */
export async function readSecretTwice(question) {
  const first = await readSecret(question)
  const second = await readSecret('再输入一遍：')
  if (first !== second) throw Object.assign(new Error('两次输入不一致'), { code: 'mismatch' })
  return first
}
