// 插件 SDK（计划 §11.3）：`plugin new` 脚手架、`plugin validate` 静态校验、`plugin test` 跑插件自己的测试。
// 校验全程不执行插件代码（只 `node --check` 看语法）；只有 `plugin test` 会真的跑起来。
import { spawn as spawnChild, spawnSync } from 'node:child_process'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { EXIT, failure } from '../errors.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, err, out } from '../output.mjs'
import { isExactSemver, isValidPackageName } from './registry.mjs'
import { LIFECYCLE_SCRIPTS, collectFiles, normalizeDeclaredPermissions } from './static-check.mjs'

const USAGE_NEW = '用法：tokenworks plugin new <名字> [--dir <目录>]'
const USAGE_VALIDATE = '用法：tokenworks plugin validate <目录> [--json]'
const USAGE_TEST = '用法：tokenworks plugin test <目录>'

const exists = file => stat(file).then(() => true, () => false)
const isFile = file => stat(file).then(info => info.isFile(), () => false)

const readJson = async file => {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch { return null }
}

/** 包名 → 宿主方法的名字空间（@ustc/tokenworks-remote → tokenworksRemote）。 */
function namespaceOf(name) {
  const base = name.includes('/') ? name.split('/')[1] : name
  const camel = base.replace(/[^a-zA-Z0-9]+(.)?/g, (_match, character) => (character ? character.toUpperCase() : ''))
  return /^[A-Za-z]/.test(camel) ? camel : `plugin${camel.charAt(0).toUpperCase()}${camel.slice(1)}`
}

/** 包名 → cordis.patch.yml 里的插件 id（只留小写字母、数字与连字符）。 */
function patchIdOf(name) {
  const base = name.includes('/') ? name.split('/')[1] : name
  const id = base.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return /^[a-z0-9]/.test(id) ? id : `plugin-${id}`
}

/**
 * 生成一行 import 语句。构建脚本按文本扫描 lib 里的相对 import（安装包必须自包含），
 * 脚手架要生成的 import 指向的是插件自己的目录，所以这句在运行时拼出来，源码里不出现这样的字面量。
 */
const importLine = (clause, module) => `import ${clause} from ${JSON.stringify(module)}`

function scaffoldFiles(name, { dshVersion, runtimeVersion }) {
  const namespace = namespaceOf(name)
  const id = patchIdOf(name)
  const manifest = {
    name,
    version: '0.1.0',
    type: 'module',
    exports: {
      '.': './lib/index.js',
      './typert': './lib/typert.host.js',
      './remote': './lib/typert.remote-client.js',
    },
    dsh: {
      bundle: { patch: './cordis.patch.yml' },
      client: { platform: 'web', inject: [] },
    },
    engines: { dsh: dshVersion },
    tokenworks: {
      permissions: { network: false, credentials: false, native: false, childProcess: false, filesystem: false },
      runtime: runtimeVersion,
    },
  }
  return {
    'package.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'cordis.patch.yml': `- insert:\n    - id: ${id}\n      name: ${name}\n`,
    'lib/index.js': [
      '// 插件入口：DSH 挂载插件时调用 apply(ctx, config)。',
      '// 在这里注册宿主方法（描述见 lib/typert-schemas.js）与订阅事件；模块顶层不要做副作用。',
      'export function apply(ctx, config) {',
      '  // ctx：cordis 上下文；config：profile 里给这个插件的配置。',
      '}',
      '',
    ].join('\n'),
    'lib/typert-schemas.js': [
      '// 宿主方法的参数描述（写法同 tokenworks-remote）：网关按它校验调用。',
      '// 这里不引入任何依赖：schema 用普通对象描述，create() 原样返回。',
      `const pkg = ${JSON.stringify(name)}`,
      `const namespace = ${JSON.stringify(namespace)}`,
      "const codec = (name, schema) => ({ mode: 'strict', create() { return this.schema }, typeSymbol: `${pkg}#${name}`, schema })",
      "const parameter = (name, schema) => ({ name, wire: name, source: 'json', codec: codec(name, schema) })",
      "const result = codec('State', { kind: 'unknown' })",
      'export const descriptors = [',
      "  ['ping', []],",
      '].map(([method, parameters]) => ({',
      '  id: `${pkg}#${namespace}/${method}`,',
      '  service: namespace,',
      '  namespace,',
      '  method,',
      '  parameters,',
      '  result,',
      "  invocation: { kind: 'direct' },",
      "  sourceLocation: { file: 'lib/index.js', line: 1, column: 1 },",
      '}))',
      '',
    ].join('\n'),
    'lib/typert-manifest.mjs': [
      '// Host 面与 Client 面的 Typert 形状（与 edition/shared/typert-manifest.mjs 相同，插件自带一份）。',
      'export function hostTypert(packageName, invocations) {',
      "  return { package: packageName, face: 'host', schemas: [], invocations, model: { services: [], events: [], objects: [] } }",
      '}',
      '',
      'export function remoteTypert(packageName, descriptors) {',
      '  return { package: packageName, descriptors }',
      '}',
      '',
    ].join('\n'),
    'lib/typert.host.js': [
      '// Host 面的 Typert 清单：dsh-typert-loader 在插件挂载时读它。',
      importLine('{ hostTypert }', './typert-manifest.mjs'),
      importLine('{ descriptors }', './typert-schemas.js'),
      `export const TYPERT = hostTypert(${JSON.stringify(name)}, descriptors)`,
      'export default TYPERT',
      '',
    ].join('\n'),
    'lib/typert.remote-client.js': [
      '// Client 面挂载进 ctx.remote 的描述（$mount 的参数）。',
      importLine('{ remoteTypert }', './typert-manifest.mjs'),
      importLine('{ descriptors }', './typert-schemas.js'),
      `export const TYPERT_REMOTE = remoteTypert(${JSON.stringify(name)}, descriptors)`,
      'export default TYPERT_REMOTE',
      '',
    ].join('\n'),
    'test/plugin.test.mjs': [
      '// 插件自己的测试：tokenworks plugin test <目录> 会用 node --test 跑这个目录。',
      "import test from 'node:test'",
      "import assert from 'node:assert/strict'",
      importLine('{ apply }', '../lib/index.js'),
      '',
      "test('入口导出 apply', () => {",
      "  assert.equal(typeof apply, 'function')",
      '})',
      '',
    ].join('\n'),
  }
}

/** `tokenworks plugin new <名字> [--dir <目录>]` */
export async function newPluginCommand(layout, args) {
  const options = parseMachineOptions(args, { strings: ['dir'] })
  if (options.positional.length !== 1) throw failure('usage', USAGE_NEW)
  const name = options.positional[0]
  if (!isValidPackageName(name)) throw failure('invalid-name', `不是合法的 npm 包名：${name}`)
  const target = path.join(path.resolve(options.dir ?? process.cwd()), ...name.split('/'))
  if (await exists(target)) throw failure('already-exists', `目录已存在，不覆盖：${target}`)

  const dshManifest = await readJson(path.join(layout.runtimeTree, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  const build = await readJson(layout.buildFile)
  const files = scaffoldFiles(name, {
    dshVersion: typeof dshManifest?.version === 'string' ? dshManifest.version : '*',
    runtimeVersion: typeof build?.version === 'string' ? build.version : '0.0.0',
  })
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(target, relative)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, content)
  }
  if (options.json === true) {
    emitJson({ ok: true, name, directory: target, files: Object.keys(files).sort() })
    return EXIT.ok
  }
  out(`已生成 ${name}：${target}`)
  out('下一步：tokenworks plugin validate ' + target)
  return EXIT.ok
}

const EXPORTS_APPLY = /export\s+(?:async\s+)?function\s+apply\b|export\s+(?:const|let|var)\s+apply\b|export\s*\{[^}]*\bapply\b|export\s+default\s+class\b/
const EXPORTS_TYPERT = /export\s+(?:const|let|var)\s+TYPERT\b|export\s*\{[^}]*\bTYPERT\b/
const EXPORTS_TYPERT_REMOTE = /export\s+(?:const|let|var)\s+TYPERT_REMOTE\b|export\s*\{[^}]*\bTYPERT_REMOTE\b/

/**
 * `tokenworks plugin validate <目录> [--json]`
 * @returns {Promise<number>} 0 通过；1 有问题
 */
export async function validatePluginCommand(args) {
  const options = parseMachineOptions(args)
  if (options.positional.length !== 1) throw failure('usage', USAGE_VALIDATE)
  const directory = path.resolve(options.positional[0])
  const problems = []
  const problem = (id, message) => problems.push({ id, message })
  const manifest = await readJson(path.join(directory, 'package.json'))
  if (manifest === null) {
    problem('package-json', `读不了 ${path.join(directory, 'package.json')}`)
  } else {
    if (!isValidPackageName(manifest.name)) problem('name', `package.json 里的 name 不合法：${String(manifest.name)}`)
    if (!isExactSemver(manifest.version)) problem('version', `package.json 里的 version 不是精确的 semver：${String(manifest.version)}`)
    if (manifest.type !== 'module') problem('type', "package.json 里的 type 必须是 module")

    const exported = manifest.exports
    if (exported === null || typeof exported !== 'object' || Array.isArray(exported)) {
      problem('exports', 'package.json 里没有 exports')
    } else {
      for (const key of ['.', './typert', './remote']) {
        if (typeof exported[key] !== 'string') problem('exports', `exports 里缺 ${key}`)
      }
      for (const [key, value] of Object.entries(exported)) {
        if (typeof value !== 'string') { problem('exports', `exports[${key}] 必须是字符串`); continue }
        const file = path.resolve(directory, value)
        if (!file.startsWith(path.resolve(directory) + path.sep) || !(await isFile(file))) problem('exports', `exports[${key}] 指向的文件不存在：${value}`)
      }
      const entry = typeof exported['.'] === 'string' ? path.resolve(directory, exported['.']) : null
      if (entry !== null && await isFile(entry)) {
        const checked = spawnSync(process.execPath, ['--check', entry], { encoding: 'utf8' })
        if (checked.status !== 0) problem('entry-syntax', `入口有语法错误：${String(checked.stderr ?? '').trim().split('\n')[0] ?? 'node --check 失败'}`)
        const source = await readFile(entry, 'utf8')
        if (!EXPORTS_APPLY.test(source)) problem('entry-export', '入口没有导出 apply，也没有默认导出的类')
      }
      for (const [key, pattern, label] of [['./typert', EXPORTS_TYPERT, 'TYPERT'], ['./remote', EXPORTS_TYPERT_REMOTE, 'TYPERT_REMOTE']]) {
        if (typeof exported[key] !== 'string') continue
        const file = path.resolve(directory, exported[key])
        if (!(await isFile(file))) continue
        if (!pattern.test(await readFile(file, 'utf8'))) problem('typert-export', `${key} 没有导出 ${label}`)
      }
    }

    const patch = manifest.dsh?.bundle?.patch
    const patches = typeof patch === 'string' ? [patch] : Array.isArray(patch) ? patch : null
    if (patches === null || patches.length === 0) problem('bundle-patch', 'package.json 里没有 dsh.bundle.patch')
    else {
      for (const value of patches) {
        if (typeof value !== 'string' || !(await isFile(path.resolve(directory, value)))) problem('bundle-patch', `dsh.bundle.patch 指向的文件不存在：${String(value)}`)
      }
    }
    const patchFile = path.join(directory, 'cordis.patch.yml')
    if (!(await isFile(patchFile))) {
      problem('cordis-patch', '没有 cordis.patch.yml')
    } else {
      const text = await readFile(patchFile, 'utf8')
      if (!/^\s*-\s*insert:\s*$/m.test(text) || !/^\s+-\s+\S/m.test(text)) problem('cordis-patch', 'cordis.patch.yml 里没有 insert 列表')
    }

    if (manifest.engines !== undefined && (manifest.engines === null || typeof manifest.engines !== 'object' || Array.isArray(manifest.engines))) {
      problem('engines', 'engines 必须是对象')
    } else if (typeof manifest.engines?.dsh === 'string' && manifest.engines.dsh.length === 0) {
      problem('engines', 'engines.dsh 不能是空字符串')
    }

    if (manifest.tokenworks?.permissions === undefined) problem('permissions', 'package.json 里没有 tokenworks.permissions（权限清单）')
    else {
      const normalized = normalizeDeclaredPermissions(manifest.tokenworks.permissions)
      if (!normalized.ok) problem('permissions', normalized.message)
    }

    const scripts = manifest.scripts !== null && typeof manifest.scripts === 'object' && !Array.isArray(manifest.scripts) ? manifest.scripts : {}
    for (const name of LIFECYCLE_SCRIPTS) {
      if (typeof scripts[name] === 'string' && scripts[name].length > 0) problem('lifecycle-script', `声明了 ${name} 脚本；插件不该带安装脚本`)
    }
  }

  if (await exists(directory)) {
    for (const file of await collectFiles(directory).catch(() => [])) {
      if (file.path.endsWith('.node') || file.path.endsWith('binding.gyp') || file.path.split('/').includes('prebuilds')) {
        problem('native', `插件里带了 native 模块：${file.path}`)
      }
    }
  } else {
    problem('directory', `目录不存在：${directory}`)
  }

  if (options.json === true) {
    emitJson({ ok: problems.length === 0, problems })
    return problems.length === 0 ? EXIT.ok : EXIT.failed
  }
  for (const item of problems) err(`${item.id}: ${item.message}`)
  if (problems.length === 0) out('检查通过。')
  return problems.length === 0 ? EXIT.ok : EXIT.failed
}

/**
 * `tokenworks plugin test <目录>`：在插件目录里跑 node --test，转发退出码。
 * @param {string[]} args
 * @param {{spawn?: Function}} [deps]
 */
export async function testPluginCommand(args, { spawn } = {}) {
  const options = parseMachineOptions(args)
  if (options.positional.length !== 1) throw failure('usage', USAGE_TEST)
  const directory = path.resolve(options.positional[0])
  if (!(await stat(directory).then(info => info.isDirectory(), () => false))) throw failure('not-found', `目录不存在：${directory}`)
  const child = (spawn ?? spawnChild)(process.execPath, ['--test'], { cwd: directory, stdio: 'inherit', env: process.env })
  return new Promise(resolve => {
    child.on('exit', value => resolve(typeof value === 'number' ? value : 1))
    child.on('error', () => resolve(1))
  })
}
