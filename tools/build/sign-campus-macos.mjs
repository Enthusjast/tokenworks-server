// 正式版 Mac：把校园包里的原生文件和内置浏览器签成学校 Developer ID（Hardened Runtime + 时间戳）。
// 官方打包只签它自己准备的运行时，electron-builder 又跳过运行时目录和 media-browser；这些文件之后才复制进运行时并登记清单，
// 所以要在 build-campus 末尾签好，否则公证会拒绝（第三方签名、ad-hoc 签名、无时间戳）。
import { execFileSync } from 'node:child_process'
import { closeSync, existsSync, openSync, readSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const MACH_O = new Set(['cafebabe', 'cafebabf', 'cefaedfe', 'cffaedfe', 'feedface', 'feedfacf', 'bebafeca', 'bfbafeca'])

function machO(path) {
  const descriptor = openSync(path, 'r')
  try {
    const header = Buffer.alloc(4)
    return readSync(descriptor, header, 0, 4, 0) === 4 && MACH_O.has(header.toString('hex'))
  } finally { closeSync(descriptor) }
}

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

function codesignWithRetry(identity, file, attempts = 5) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      execFileSync('/usr/bin/codesign', ['--force', '--timestamp', '--options', 'runtime', '--sign', identity, file], { stdio: 'inherit' })
      return
    } catch (error) {
      if (attempt === attempts) throw error
      console.error(`codesign 重试（${attempt}/${attempts}）：${file}`)
      sleep(attempt * 3000)
    }
  }
}

/**
 * Sign the campus native files and the bundled Chrome for Testing of a macOS release.
 * @param {string} output - Campus output directory of build-campus.
 * @param {string | undefined} identity - Developer ID Application identity from the keychain.
 * @param {string} editionRoot - TokenWorks repository root, which holds ci/sign-macos.sh.
 */
export function signCampusMacOS(output, identity, editionRoot) {
  if (!identity) throw Error('macOS release signing requires DSH_DESKTOP_MACOS_SIGNING_IDENTITY')
  let count = 0
  for (const entry of readdirSync(join(output, 'node_modules'), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = join(entry.parentPath, entry.name)
    if (!machO(file)) continue
    codesignWithRetry(identity, file)
    count++
  }
  console.log(`Signed ${count} campus native files`)
  const browser = join(output, 'media-browser')
  if (!existsSync(browser)) return
  // 下载留下的扩展属性会让 zip 带上 __MACOSX 资源分支，公证同样拒收。
  execFileSync('/usr/bin/xattr', ['-cr', browser], { stdio: 'inherit' })
  for (const app of readdirSync(browser, { recursive: true }).filter(path => /\.app$/u.test(path) && !/\.app\//u.test(path))) {
    execFileSync('bash', [join(editionRoot, 'ci/sign-macos.sh'), join(browser, app), identity], { stdio: 'inherit' })
  }
}
