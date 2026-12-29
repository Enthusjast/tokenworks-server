import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { isQoderLink } from '../lib/browser-login.js'
import { ARGS, WORK_BASE, childEnvironment, workPrefix } from '../lib/one-shot.js'
import { MAX_SHOWN, checkTask, confirmation } from '../lib/task.js'
import { readConfig } from '../lib/plugin.js'
import { findCli } from '../lib/sign-in.js'
import { formatApprovalCard } from '../../dsh-wechat/lib/adapter/approval-format.js'
import { CLI, WINDOWS, alive, setup, until } from './harness.mjs'

// 要用 sh 或符号链接的用例不在 Windows 上运行。
const posixTest = WINDOWS ? test.skip : test
const slower = WINDOWS ? 4 : 1

const fails = (promise, code) => assert.rejects(promise, error => {
  assert.equal(error.code, code)
  assert.match(error.message, /Continue without Qoder/)
  assert.doesNotMatch(error.message, /SECRET-DETAIL/)
  return true
})
const leftovers = root => readdirSync(WORK_BASE).filter(name => name.startsWith(workPrefix(root)))

test('off until the user signs in: the school model does not see the tool', async t => {
  assert.deepEqual(readConfig(), { cliPath: '', timeoutMs: 180_000 })
  assert.throws(() => readConfig({ cliPath: 'qodercn' }), /absolute/)
  assert.equal(setup(t, { signedIn: false }).tools.size, 0)
  const other = setup(t, { platform: 'freebsd' })
  assert.deepEqual([other.tools.size, other.commands.size], [0, 0])
  assert.deepEqual(other.actions.state(), { state: 'unsupported' })
  assert.equal(setup(t, { platform: 'win32' }).tools.size, 1)
  assert.equal(setup(t).tools.size, 1)
})

test('sends exactly the confirmed text, over stdin, with the approved flags', async t => {
  const host = setup(t, { scenario: 'ok' })
  const task = '第一行 "quoted" $(whoami)\n\tsecond 🧑‍🔬'
  assert.deepEqual(await host.ask(task), { answer: '答案 42' })
  const seen = host.record()
  assert.equal(seen.stdin, task)
  assert.deepEqual(seen.argv, [...ARGS])
  assert.ok(!seen.argv.join(' ').includes('quoted'))
  assert.deepEqual(ARGS.slice(0, 2), ['--tools', ''])
  for (const flag of ['--yolo', '--dangerously-skip-permissions', 'bypass_permissions']) assert.ok(!ARGS.includes(flag))
  assert.deepEqual(seen.cwdFiles, [])
  for (const dir of ['logs/runs', 'logs/sessions', 'projects']) assert.deepEqual(readdirSync(join(host.root, dir)), []) // Qoder 日志里的内容也删掉
  assert.ok(seen.tempFile.includes('tokenworks-qoder-') && !existsSync(seen.tempFile))
  assert.ok(!existsSync(seen.cwd))
  assert.deepEqual(leftovers(host.root), [])
  assert.equal(seen.env.QODERCN_CONFIG_DIR, host.root)
  assert.equal(host.asked[0].displayReason.en.split('[TEXT TO SEND]\n')[1].replaceAll('⏎\n', '\n'), task)
})

test('no Qoder settings or tokens from the user environment reach the CLI', async t => {
  const names = ['QODERCN_PERSONAL_ACCESS_TOKEN', 'QODERCN_SERVICE_ACCOUNT_KEY', 'QODERCN_PERMISSION_MODE', 'QODERCN_APPEND_SYSTEM_PROMPT', 'QODERCN_CONFIG_DIR']
  for (const name of names) process.env[name] = 'from-user'
  t.after(() => names.forEach(name => delete process.env[name]))
  const host = setup(t, { scenario: 'ok' })
  await host.ask('hi')
  const { env } = host.record()
  assert.deepEqual(Object.keys(env).filter(key => /^QODER/i.test(key)), ['QODERCN_CONFIG_DIR'])
  assert.equal(env.QODERCN_CONFIG_DIR, host.root)
  assert.ok('QODERCN_PERSONAL_ACCESS_TOKEN' in childEnvironment('/x', {}))
})

test('asks every time, and sends nothing without a clear yes', async t => {
  const twice = setup(t, { scenario: 'ok' })
  await twice.ask('hi'); await twice.ask('hi')
  assert.equal(twice.asked.length, 2)
  for (const answer of ['rejected', 'cancelled', 'unavailable', null, true]) {
    const host = setup(t, { answer })
    await assert.rejects(host.ask('hi'), /Nothing was sent to Qoder/)
    assert.equal(host.subprocess.spawned, 0)
  }
})

test('refuses when confirmation is off, in subagents, and for text that cannot be shown exactly', async t => {
  const never = setup(t, { policy: 'never' })
  await assert.rejects(never.ask('hi'), /confirmation turned off/)
  const host = setup(t)
  await assert.rejects(host.ask('hi', { origin: 'subagent' }), /main conversation/)
  for (const bad of ['', '  ', undefined, 'a\u202eb', 'a\u200bb', 'a\u0000b', 'x'.repeat(MAX_SHOWN + 1), '\n'.repeat(MAX_SHOWN)]) await assert.rejects(host.ask(bad))
  assert.equal(never.asked.length + host.asked.length + never.subprocess.spawned + host.subprocess.spawned, 0)
  assert.equal(checkTask('a\r\nb'), 'a\nb')
})

test('the longest task still fits whole on a WeChat approval card', () => {
  const { reason } = confirmation(checkTask('a\n' + '字'.repeat(MAX_SHOWN - 3)))
  const card = formatApprovalCard({ toolName: 'ask_qoder', reason }, 9, 9)
  assert.ok(card.includes(reason), `card is ${card.length} characters`)
})

for (const [scenario, code] of [
  ['code:105', 'not_signed_in'], ['exit:41', 'not_signed_in'], ['signed-out', 'not_signed_in'], ['exit:127', 'not_installed'],
  ['code:117', 'no_credits'], ['code:118', 'no_credits'], ['soft-error', 'no_credits'],
  ['code:500', 'offline'], ['code:10408', 'timed_out'], ['code:406', 'refused'],
  ['code:9999', 'failed'], ['unknown', 'failed'], ['empty', 'failed'], ['exit:3', 'failed'], ['exit:0', 'failed'],
  ['tools', 'not_isolated'], ['mcp', 'not_isolated'], ['bypass', 'not_isolated'], ['tool-use', 'not_isolated'], ['flood', 'too_large'],
]) test(`failure: ${scenario} -> ${code}`, async t => {
  const host = setup(t, { scenario })
  await fails(host.ask('hi'), code)
  assert.ok(!alive(host.record().pid))
  assert.ok(!existsSync(host.record().cwd))
})

test('missing CLI and missing sign-in are reported before asking', async t => {
  const missing = setup(t, { config: { cliPath: '/nonexistent/qodercn' } })
  await fails(missing.ask('hi'), 'not_installed')
  const unsigned = setup(t)
  rmSync(unsigned.root, { recursive: true })
  await fails(unsigned.ask('hi'), 'not_signed_in')
  assert.equal(missing.asked.length + unsigned.asked.length, 0)
})

test('tolerates unknown output, and a CLI that does not exit after its answer', async t => {
  assert.deepEqual(await setup(t, { scenario: 'noise' }).ask('hi'), { answer: 'no newline' })
  const host = setup(t, { scenario: 'lingers' })
  assert.deepEqual(await host.ask('hi'), { answer: 'done' })
  assert.ok(!alive(host.record().pid))
})

test('time limit stops the whole process tree, even one that ignores SIGTERM', async t => {
  for (const scenario of ['grandchild', 'stubborn']) {
    const host = setup(t, { scenario, config: { timeoutMs: 1_000 * slower } })
    await fails(host.ask('hi'), 'timed_out')
    const { pid, grandchild } = host.record()
    assert.ok(!alive(pid))
    if (grandchild) await until(() => !alive(grandchild))
  }
})

test('the time limit does not include waiting for the user', async t => {
  const host = setup(t, { scenario: 'ok', config: { timeoutMs: 1_500 * slower }, answer: () => new Promise(resolve => setTimeout(resolve, 1_800 * slower, 'allowed-once')) })
  assert.equal((await host.ask('hi')).answer, '答案 42')
})

test('cancelling the turn stops Qoder; only one call runs at a time', async t => {
  const host = setup(t, { scenario: 'hang' })
  const stop = new AbortController()
  const call = host.ask('hi', { signal: stop.signal })
  call.catch(() => {})
  const { pid } = await until(() => host.record())
  await fails(host.ask('again'), 'busy')
  stop.abort()
  await assert.rejects(call, { name: 'AbortError' })
  assert.ok(!alive(pid))
})

test('two calls approved at the same moment start only one process', async t => {
  const host = setup(t, { scenario: 'ok' })
  const results = await Promise.allSettled([host.ask('a'), host.ask('b')])
  assert.deepEqual(results.map(row => row.status).sort(), ['fulfilled', 'rejected'])
  assert.equal(host.subprocess.spawned, 1)
})

test('unloading the plugin stops a running call', async t => {
  const host = setup(t, { scenario: 'hang' })
  const call = host.ask('hi'); call.catch(() => {})
  const { pid } = await until(() => host.record())
  await host.disposers[0]()
  await fails(call, 'cancelled')
  assert.ok(!alive(pid))
})

const runScript = text => execFileSync('/bin/sh', ['-c', text.split('\n')[1]], { stdio: 'pipe', env: { ...process.env, TERM: 'dumb', QODERCN_PERSONAL_ACCESS_TOKEN: 'user-pat', QODERCN_PERMISSION_MODE: 'yolo' } }).toString()

const withLogin = (t, how, options) => {
  const host = setup(t, { signedIn: false, ...options })
  mkdirSync(host.root); writeFileSync(join(host.root, 'login'), how)
  return host
}
/** 记录打开了什么，不真的打开浏览器或终端。 */
const catchOpened = host => {
  const spawn = host.subprocess.spawn, opened = []
  host.subprocess.spawn = options => {
    if (!/(^|\/)(xdg-)?open$/.test(options.argv[0])) return spawn.call(host.subprocess, options)
    opened.push(options.argv[1])
    return { stdout: { resume() {} }, done: Promise.resolve({ exitCode: 0 }) }
  }
  return opened
}

test('one command to turn on: sign in through the browser, then the tool appears by itself', async t => {
  for (const name of ['QODERCN_PERSONAL_ACCESS_TOKEN', 'QODERCN_PERMISSION_MODE']) { process.env[name] = 'from-user'; t.after(() => delete process.env[name]) }
  const host = setup(t, { signedIn: false })
  assert.match((await host.command('')).text, /Qoder is off.*\/qoder on/)
  const first = await host.command('on')
  assert.match(first.text.split('\n')[0], /Qoder cloud.*improve its service.*\/qoder on agree/)
  assert.match(first.text, /third-party model[^]*Sharing is on[^]*Never send classified content/)
  assert.equal(host.subprocess.spawned, 0) // 同意之前不登录，也不建目录
  assert.ok(!existsSync(host.root))
  const { kind, text } = await host.command(' on agree')
  assert.equal(kind, 'success')
  assert.match(text, /in your browser/)
  assert.doesNotMatch(text + JSON.stringify(host.actions.state()), /ONE-TIME-SECRET|https/)
  if (!WINDOWS) assert.equal(statSync(host.root).mode & 0o777, 0o700)
  assert.equal(host.tools.size, 0)
  await until(() => host.tools.size === 1)
  await until(() => host.actions.state().models.length === 2 && !host.actions.state().refreshing) // 登录后自动读一次模型
  assert.equal(readFileSync(join(host.root, 'auth'), 'utf8'), '') // 用户环境里的 QODER* 没有传给登录
  assert.deepEqual(leftovers(host.root), [])
  assert.match((await host.command('')).text, /Qoder is on/)
  assert.match((await host.command('on')).text, /Qoder is on/)
  assert.equal((await host.ask('hi')).answer, '答案 42')
})

test('browser sign-in: open the same page again, cancel, or switch to the terminal', async t => {
  const host = withLogin(t, 'hang')
  const opened = catchOpened(host)
  assert.deepEqual(await host.actions.signIn(), { state: 'signing', via: 'browser', link: true, terminal: true })
  assert.deepEqual(opened, []) // 第一次由 Qoder CLI 自己打开，不重复开
  assert.deepEqual(await host.actions.signIn(), { state: 'signing', via: 'browser', link: true, terminal: true })
  assert.deepEqual(opened, ['https://qoder.cn/simulated?code=ONE-TIME-SECRET'])
  assert.equal(host.subprocess.spawned, 1)
  const terminal = await host.actions.signInWithTerminal()
  assert.equal(terminal.via, 'terminal')
  assert.equal(terminal.fellBack, false)
  assert.deepEqual(leftovers(host.root), []) // 浏览器那次登录已经停掉
  assert.deepEqual(await host.actions.signIn(), { state: 'signing', via: 'browser', link: true, terminal: true })
  assert.deepEqual(await host.actions.turnOff(), { state: 'off', incomplete: false, terminal: true })
  assert.ok(!existsSync(host.root))
  assert.deepEqual(leftovers(host.root), [])
})

for (const how of ['needs-terminal', 'quiet-success', 'late-exit', 'bad-link']) test(`browser sign-in cannot start (${how}): the terminal opens instead`, async t => {
  const host = withLogin(t, how, { platform: 'darwin' })
  const opened = catchOpened(host)
  await host.actions.signIn()
  await until(() => host.actions.state().via === 'terminal')
  assert.deepEqual(host.actions.state(), { state: 'signing', via: 'terminal', fellBack: true })
  assert.match((await host.command('')).text, /could not start.*Terminal/)
  assert.equal(opened.length, 1)
  assert.ok(opened[0].startsWith(host.root))
  assert.equal(host.tools.size, 0)
})

test('browser sign-in that is refused or takes too long stays off and offers a retry', async t => {
  const refused = withLogin(t, 'fail')
  await refused.actions.signIn()
  await until(() => refused.actions.state().state === 'off')
  assert.deepEqual(refused.actions.state(), { state: 'off', incomplete: true, terminal: true })
  const slow = withLogin(t, 'hang', { login: { limitMs: 600 } })
  await slow.actions.signIn()
  await until(() => slow.actions.state().state === 'off')
  assert.deepEqual(slow.actions.state(), { state: 'off', incomplete: true, terminal: true })
})

test('unloading the plugin stops a browser sign-in', async t => {
  const host = withLogin(t, 'hang')
  await host.actions.signIn()
  await Promise.all(host.disposers.map(dispose => dispose()))
  assert.deepEqual(leftovers(host.root), [])
})

test('only Qoder\'s own https links are ever opened', () => {
  for (const good of ['https://qoder.cn/a', 'https://login.qoder.cn/?x=1', 'https://qoder.com/']) assert.ok(isQoderLink(good), good)
  for (const bad of ['http://qoder.cn/', 'https://qoder.cn.example.com/', 'https://notqoder.cn/', 'https://user@qoder.cn/', 'file:///etc/passwd', 'https://evil.com/?qoder.cn', '']) assert.ok(!isQoderLink(bad), bad)
})

posixTest('a failed sign-in stays off and says how to retry', async t => {
  const host = setup(t, { signedIn: false })
  mkdirSync(host.root); writeFileSync(join(host.root, 'login'), 'fail')
  assert.match(runScript(`\n${(await host.actions.signInWithTerminal()).command}`), /did not finish/)
  await until(() => host.actions.state().state === 'off')
  assert.deepEqual(host.actions.state(), { state: 'off', incomplete: true, terminal: true })
  assert.match((await host.command('')).text, /last sign-in did not finish.*\/qoder on/)
  assert.equal(host.tools.size, 0)
})

posixTest('turning off while the sign-in window is open leaves nothing behind', async t => {
  const host = setup(t, { signedIn: false })
  mkdirSync(host.root); writeFileSync(join(host.root, 'login'), 'slow')
  const { command } = await host.actions.signInWithTerminal()
  const child = spawn('/bin/sh', ['-c', command], { env: { ...process.env, TERM: 'dumb' } })
  let out = ''; child.stdout.on('data', chunk => { out += chunk })
  const closed = new Promise(resolve => child.once('close', resolve))
  await until(() => out.includes('模拟登录'))
  assert.equal((await host.command('off')).kind, 'success')
  await closed
  assert.match(out, /was cancelled/)
  assert.ok(!existsSync(host.root))
  assert.equal(host.tools.size, 0)
})

test('in terminal sign-in on macOS the window opens by itself; if it cannot, a short command is shown', async t => {
  for (const [exitCode, expected] of [[0, /in the Terminal window/], [1, /Run this in a terminal[^]*\nsh '/]]) {
    const host = setup(t, { signedIn: false, platform: 'darwin' })
    let argv
    host.subprocess.spawn = options => { argv = options.argv; return { stdout: { resume() {} }, done: Promise.resolve({ exitCode }) } }
    await host.actions.signInWithTerminal()
    assert.match((await host.command('')).text, expected)
    assert.equal(argv[0], '/usr/bin/open')
    assert.ok(argv[1].startsWith(host.root))
    await host.command('off')
  }
})

posixTest('an expired sign-in withdraws the tool and says how to fix it', async t => {
  const host = setup(t, { scenario: 'code:105' })
  await assert.rejects(host.ask('hi'), /expired\. The user can open Plugins → Qoder, or type \/qoder on/)
  await until(() => host.tools.size === 0)
  assert.deepEqual(host.actions.state(), { state: 'expired', incomplete: false, terminal: true })
  assert.match((await host.command('')).text, /expired.*\/qoder on/)
  // 重启后仍记得是过期；重新登录后恢复。
  const { command } = await host.actions.signInWithTerminal()
  runScript(`\n${command}`)
  await until(() => host.tools.size === 1)
  assert.equal(host.actions.state().state, 'on')
  assert.ok(!existsSync(join(host.root, '.tokenworks-expired')))
})

posixTest('finds the CLI by itself, and says where to get it when it is missing', async t => {
  const found = setup(t, { config: { cliPath: '' }, find: () => CLI, scenario: 'ok' })
  assert.equal((await found.ask('hi')).answer, '答案 42')
  const none = setup(t, { config: { cliPath: '' }, find: () => '', signedIn: false })
  const result = await none.command('on')
  assert.equal(result.kind, 'error')
  assert.match(result.text, /not found.*docs\.qoder\.cn/)
  assert.ok(!existsSync(none.root))
  const bin = join(none.base, 'bin'); mkdirSync(bin); symlinkSync(CLI, join(bin, 'qodercn'))
  // Qoder IDE 会放一个同名的 qodercn 转发脚本，没装 CLI 时运行它只会以 127 退出：不能算已安装。
  const entry = join(none.base, '.qoder-cn/entry'); mkdirSync(entry, { recursive: true }); symlinkSync(CLI, join(entry, 'qodercn'))
  assert.equal(findCli({ PATH: `relative:${bin}` }, none.base), '')
  symlinkSync(CLI, join(bin, 'qoderclicn'))
  assert.equal(findCli({ PATH: `relative:${bin}` }, none.base), join(bin, 'qoderclicn'))
  const native = join(none.base, '.qoder-cn/bin/qoderclicn'); mkdirSync(native, { recursive: true }); symlinkSync(CLI, join(native, 'qoderclicn'))
  assert.equal(findCli({ PATH: '' }, none.base), join(native, 'qoderclicn'))
})

test('replies in the app language only', async t => {
  const zh = await setup(t, { signedIn: false, language: 'zh-CN' }).command('')
  assert.equal(zh.text, 'Qoder 未开启。输入 /qoder on 开启，需要登录你自己的 Qoder 账号。')
  assert.doesNotMatch((await setup(t, { signedIn: false }).command('')).text, /\p{Script=Han}/u)
  assert.match((await setup(t, { signedIn: false, language: 'zh-CN' }).command('on')).text.split('\n')[0], /Qoder 云端.*改进它的服务.*\/qoder on agree/)
  assert.doesNotMatch((await setup(t, { signedIn: false }).command('on')).text, /\p{Script=Han}/u)
})

posixTest('off stops a running call, removes everything and never follows a symlink', async t => {
  const host = setup(t, { scenario: 'hang' })
  mkdirSync(join(host.root, 'logs')); writeFileSync(join(host.root, 'logs/run.log'), 'x')
  const call = host.ask('hi'); call.catch(() => {})
  const { pid } = await until(() => host.record())
  assert.match((await host.command('')).text, /answering/)
  assert.equal((await host.command('off')).kind, 'success')
  await fails(call, 'cancelled')
  assert.ok(!alive(pid) && !existsSync(host.root))
  assert.equal(host.tools.size, 0)
  const linked = setup(t, { signedIn: false })
  const outside = join(linked.base, 'mine'); mkdirSync(outside); writeFileSync(join(outside, 'keep'), '')
  symlinkSync(outside, linked.root)
  assert.equal((await linked.command('on agree')).kind, 'error')
  assert.equal((await linked.command('off')).kind, 'success')
  assert.ok(existsSync(join(outside, 'keep')) && !existsSync(linked.root))
  assert.equal((await linked.command('nope')).kind, 'error')
})

posixTest('the page and the commands share one state', async t => {
  assert.deepEqual(setup(t, { config: { cliPath: '' }, find: () => '', signedIn: false }).actions.state(), { state: 'missing', signedIn: false })
  assert.deepEqual(setup(t, { config: { cliPath: '' }, find: () => '' }).actions.state(), { state: 'missing', signedIn: true })
  const host = setup(t, { signedIn: false })
  assert.deepEqual(host.actions.state(), { state: 'off', incomplete: false, terminal: true })
  const [first, second] = await Promise.all([host.actions.signInWithTerminal(), host.actions.signInWithTerminal()]) // 连点两次只开一个窗口
  assert.equal(first.state, 'signing')
  assert.equal(first.command, second.command)
  assert.match((await host.command('')).text, /Run this in a terminal/)
  const again = await host.actions.signInWithTerminal()
  assert.notEqual(again.command, first.command)
  assert.match(runScript(`\n${again.command}`), /Signed in/)
  await until(() => host.actions.state().state === 'on')
  assert.deepEqual(await host.actions.turnOff(), { state: 'off', incomplete: false, terminal: true })
  assert.ok(!existsSync(host.root))
})

test('turning off removes only this profile\'s leftover temporary folders', async t => {
  const mine = setup(t), other = setup(t)
  const folders = [mine, other].map(host => join(WORK_BASE, `${workPrefix(host.root)}left`))
  t.after(() => folders.forEach(path => rmSync(path, { recursive: true, force: true })))
  folders.forEach(path => mkdirSync(path))
  await mine.actions.turnOff()
  assert.deepEqual(folders.map(path => existsSync(path)), [false, true])
})

// ── Windows：在各系统上模拟，真实 Windows 上也运行 ──
const LINK = 'https://qoder.cn/simulated?code=ONE-TIME-SECRET'
const windowsLogin = (t, how, openExternal, options) => {
  const opened = []
  const host = withLogin(t, how, { platform: 'win32', desktopServices: { openExternal: openExternal ?? (async link => { opened.push(link) }) }, ...options })
  return { host, opened }
}

test('Windows: the desktop app opens the sign-in page, the CLI only prints the link', async t => {
  const { host, opened } = windowsLogin(t, 'ok')
  assert.match((await host.command('on agree')).text, /in your browser/)
  await until(() => host.tools.size === 1)
  assert.deepEqual(opened, [LINK])
  await until(() => host.actions.state().models.length === 2 && !host.actions.state().refreshing)
  assert.equal(host.subprocess.spawned, 2) // 登录和读取模型，没有另外启动打开链接的程序
  assert.equal(JSON.parse(readFileSync(join(host.base, 'login.json'), 'utf8')).browser, 'www-browser')
  assert.equal((await host.ask('hi')).answer, '答案 42')
  assert.deepEqual(leftovers(host.root), [])
})

test('other systems leave opening the page to the CLI', async t => {
  let opened = 0
  const host = withLogin(t, 'ok', { desktopServices: { openExternal: async () => { opened++ } } })
  await host.actions.signIn()
  await until(() => host.tools.size === 1)
  assert.equal(opened, 0)
  assert.equal(JSON.parse(readFileSync(join(host.base, 'login.json'), 'utf8')).browser, process.env.BROWSER ?? null)
})

test('Windows: open again and cancel work while the desktop app is still asking about the link', async t => {
  const waiting = []
  const { host } = windowsLogin(t, 'hang', link => { waiting.push(link); return new Promise(() => {}) })
  const signing = { state: 'signing', via: 'browser', link: true, terminal: false }
  assert.deepEqual(await host.actions.signIn(), signing)
  assert.deepEqual(await host.actions.signIn(), signing)
  assert.deepEqual(await host.actions.signInWithTerminal(), signing) // 没有终端登录
  assert.deepEqual(waiting, [LINK, LINK, LINK])
  assert.equal(host.subprocess.spawned, 1)
  assert.deepEqual(await host.actions.turnOff(), { state: 'off', incomplete: false, terminal: false })
  assert.ok(!existsSync(host.root))
  const { host: declined } = windowsLogin(t, 'hang', async () => { throw new Error('cancelled') })
  assert.deepEqual(await declined.actions.signIn(), signing)
  await declined.actions.turnOff()
})

for (const how of ['needs-terminal', 'quiet-success', 'bad-link', 'fail']) test(`Windows: sign-in that does not work (${how}) offers a retry, not a terminal`, async t => {
  const { host, opened } = windowsLogin(t, how)
  await host.actions.signIn()
  await until(() => host.actions.state().state === 'off')
  assert.deepEqual(host.actions.state(), { state: 'off', incomplete: true, terminal: false })
  assert.deepEqual(readdirSync(host.root).filter(name => name.endsWith('.command')), [])
  assert.deepEqual(opened, how === 'fail' ? [LINK] : [])
})

test('Windows: only the native .exe counts, and the newest version is used when there is no plain name', t => {
  const { base } = setup(t, { signedIn: false })
  const find = PATH => findCli({ PATH }, base, 'win32')
  const put = (...parts) => { const path = join(base, ...parts); mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, '', { mode: 0o755 }); return path }
  assert.equal(find(''), '')
  for (const name of ['qoderclicn', 'qoderclicn.cmd', 'qoderclicn.ps1', 'qodercn.cmd', 'qodercn.exe']) put('bin', name)
  assert.equal(find(join(base, 'bin')), '')
  for (const name of ['qoderclicn-1.2.6.exe', 'qoderclicn-1.10.0.exe', 'qoderclicn-1.9.9.exe', 'qoderclicn-2.0.0-beta.1.exe', 'version.txt']) put('.qoder-cn/bin/qoderclicn', name)
  assert.equal(find(join(base, 'bin')), join(base, '.qoder-cn/bin/qoderclicn/qoderclicn-1.10.0.exe'))
  const plain = put('.qoder-cn/bin/qoderclicn/qoderclicn.exe')
  assert.equal(find(''), plain)
  assert.equal(find(join(base, 'bin')), plain)
  const first = put('bin', 'qoderclicn.exe')
  assert.equal(find(join(base, 'bin')), first)
})

test('Windows: a configured .cmd is reported as not installed before anything is asked', async t => {
  const cliPath = join(setup(t).base, 'qoderclicn.cmd')
  writeFileSync(cliPath, '', { mode: 0o755 })
  const host = setup(t, { platform: 'win32', config: { cliPath } })
  await fails(host.ask('hi'), 'not_installed')
  assert.deepEqual([host.asked.length, host.subprocess.spawned], [0, 0])
})

test('the status reply says when no model is turned on yet', async t => {
  const host = setup(t)
  await host.actions.refreshModels()
  assert.match((await host.command('')).text, /Qoder is on, but no model is turned on yet/)
  await host.actions.setModel('qfmodel', true, true)
  assert.match((await host.command('')).text, /Qoder is on\. Turn on models/)
})

test('an app that starts already signed in re-reads the models by itself', async t => {
  const host = setup(t, { startupRefresh: true })
  await until(() => host.actions.state().models.length === 2)
  assert.equal(host.actions.state().refreshFailed, false)
})
