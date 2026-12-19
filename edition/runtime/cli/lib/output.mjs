// 命令的输出：人类文本与 JSON 文档各走各的。JSON 字段里不放人类文本。
// 测试用 setOutput 把输出接到自己的流上，不去改全局的 process.stdout——测试运行器自己也在用它，
// 在子进程里改掉它会让运行器收不到测试结果。
let stdout = process.stdout
let stderr = process.stderr

/** @param {{out?: NodeJS.WritableStream, err?: NodeJS.WritableStream}} [streams] 不给就接回进程的标准流 */
export function setOutput({ out = process.stdout, err = process.stderr } = {}) {
  stdout = out
  stderr = err
}

export const out = line => stdout.write(`${line}\n`)
export const err = line => stderr.write(`${line}\n`)
export const emitJson = document => stdout.write(`${JSON.stringify(document, null, 2)}\n`)
/** 一行一个 JSON（事件流用）：不缩进，方便管道里的程序逐行读。 */
export const emitJsonLine = document => stdout.write(`${JSON.stringify(document)}\n`)
