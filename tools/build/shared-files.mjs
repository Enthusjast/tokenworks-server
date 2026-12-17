// edition/shared/ 的文件怎样随插件进安装包（审计 1215 R4）。
//
// 源码树里，插件 lib/ 下与共享文件同名的文件只转一手：注释之外只有一行 `export * from '../../../shared/<名>'`。
// 插件代码、测试和开发环境的软链都按这个路径引用，Node 按真实路径解析，能找到 edition/shared/。
// 安装包里每个插件必须自包含：tools/build/build-campus.mjs 复制完插件的 lib/ 后调用 bundleSharedFiles，
// 把每个转一手的文件换成共享文件本身（布局和路径不变），再检查 lib/ 里没有指出插件目录或指向不存在文件的相对 import。
// 插件不用另外登记用到哪些共享文件：放了转一手的文件就会被替换。
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

const FORWARD = /^export \* from (['"])((?:\.\.\/)+shared\/([A-Za-z0-9._-]+\.m?js))\1;?$/

/**
 * 转一手的文件：去掉空行和 // 注释行后只剩一行 export * from '…/shared/<名>'。
 * @param {string} text
 * @returns {{specifier: string, name: string} | undefined}
 */
export function sharedForward(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('//'))
  if (lines.length !== 1) return undefined
  const match = FORWARD.exec(lines[0])
  return match ? { specifier: match[2], name: match[3] } : undefined
}

function scriptFiles(directory) {
  const files = []
  const walk = folder => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (/\.(?:m?js|cjs)$/.test(entry.name)) files.push(path)
    }
  }
  if (existsSync(directory)) walk(directory)
  return files.sort()
}

/**
 * 源码树里的转一手文件（检查用）：每一项给出插件 lib 里的文件和它在源码树里实际指向的位置。
 * @param {string} libDirectory 插件源码的 lib/
 */
export function sharedForwards(libDirectory) {
  return scriptFiles(libDirectory).flatMap(file => {
    const forward = sharedForward(readFileSync(file, 'utf8'))
    return forward ? [{ file, ...forward, target: resolve(dirname(file), forward.specifier) }] : []
  })
}

// import x from './a.js'、export * from './a.js'、import './a.js'、import('./a.js')、require('./a.js')。
const RELATIVE_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(['"])(\.\.?\/[^'"\n]*)\1/g

/**
 * lib 里的相对 import 都落在插件目录之内，并且指向存在的文件。
 * @param {string} packageDirectory 安装包里的插件目录
 * @param {string} libDirectory 要检查的目录，默认 <插件>/lib
 */
export function assertSelfContained(packageDirectory, libDirectory = join(packageDirectory, 'lib')) {
  const root = resolve(packageDirectory) + sep
  for (const file of scriptFiles(libDirectory)) {
    const text = readFileSync(file, 'utf8')
    for (const [, , specifier] of text.matchAll(RELATIVE_SPECIFIER)) {
      const target = resolve(dirname(file), specifier)
      const shown = relative(packageDirectory, file).split(sep).join('/')
      if (!target.startsWith(root)) throw Error(`${shown} imports ${specifier}, outside the package; edition/shared files must be forwarded so the build can inline them`)
      const candidates = [target, `${target}.js`, `${target}.cjs`, `${target}.json`, join(target, 'index.js')]
      if (!candidates.some(path => existsSync(path) && statSync(path).isFile())) throw Error(`${shown} imports ${specifier}, which is not in the package`)
    }
  }
}

/**
 * 把安装包里插件 lib/ 下转一手的文件换成 edition/shared/ 的文件本身，再检查插件自包含。
 * @param {string} packageDirectory 安装包里的插件目录
 * @param {string} sharedDirectory edition/shared
 * @returns {string[]} 换掉的文件（相对插件目录）
 */
export function bundleSharedFiles(packageDirectory, sharedDirectory) {
  const replaced = []
  for (const file of scriptFiles(join(packageDirectory, 'lib'))) {
    const forward = sharedForward(readFileSync(file, 'utf8'))
    if (!forward) continue
    const shared = join(sharedDirectory, forward.name)
    if (!existsSync(shared)) throw Error(`${file} forwards to edition/shared/${forward.name}, which does not exist`)
    writeFileSync(file, readFileSync(shared))
    replaced.push(relative(packageDirectory, file).split(sep).join('/'))
  }
  assertSelfContained(packageDirectory)
  return replaced
}
