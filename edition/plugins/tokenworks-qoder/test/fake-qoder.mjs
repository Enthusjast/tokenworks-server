#!/usr/bin/env node
// 模拟 Qoder CLI：不联网、不用额度。消息字段照 https://docs.qoder.cn/cli/sdk/references-typescript 。
// 场景从 $QODERCN_CONFIG_DIR/scenario 读取；收到的参数、环境和标准输入记到 $QODERCN_CONFIG_DIR/../record.json。
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { leaveTraces } from './traces.mjs'

const dir = process.env.QODERCN_CONFIG_DIR
const argv = process.argv.slice(2)
if (argv[0] === '--version') { console.log('1.2.7'); process.exit(0) }
if (argv[0] === 'login') {
  const leaked = Object.keys(process.env).filter(key => /^QODER/i.test(key) && !['QODERCN_CONFIG_DIR', 'QODER_PILOT_FAKE'].includes(key))
  const how = existsSync(join(dir, 'login')) ? readFileSync(join(dir, 'login'), 'utf8') : 'ok'
  const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  // 插件在后台运行登录时，临时目录是它自己建的；终端脚本不改临时目录。
  const background = tmpdir().includes('tokenworks-qoder-')
  if (background) {
    writeFileSync(join(tmpdir(), 'login-temp'), '')
    if (how === 'needs-terminal') process.exit(1)
    if (how === 'quiet-success') process.exit(0)
    if (how === 'late-exit') { pause(400); process.exit(1) }
    if (how === 'bad-link') { console.log('open https://qoder.cn.example.com/login now'); pause(300); process.exit(1) }
    process.stderr.write('\u001b[34mhttps://qoder.cn/simulated?code=ONE-TIME-SECRET\u001b[0m\n')
    if (how === 'ok') pause(200)
  }
  console.log('（模拟登录，不联网）')
  if (how === 'slow') { pause(1200); mkdirSync(dir, { recursive: true }) }
  if (how === 'hang') pause(60_000)
  if (how === 'fail') process.exit(1)
  writeFileSync(join(dir, 'auth'), leaked.join())
  writeFileSync(join(dirname(dir), 'login.json'), JSON.stringify({ browser: process.env.BROWSER ?? null }))
  process.exit(0)
}
if (argv[0] === '--sdk') { // 只模拟“问一次、答一次”，不照搬 SDK 的内部协议
  const how = existsSync(join(dir, 'quota')) ? readFileSync(join(dir, 'quota'), 'utf8') : 'ok'
  leaveTraces(dir, 'sdk')
  writeFileSync(join(dirname(dir), 'sdk.json'), JSON.stringify({ argv, pid: process.pid, cwd: process.cwd(), env: Object.keys(process.env).filter(key => /^QODER/i.test(key)) }))
  if (how === 'exit') process.exit(1)
  process.stdin.once('data', () => { if (how === 'ok') process.stdout.write('{"ready":true}\n') })
  process.stdin.once('end', () => process.exit(0))
  await new Promise(() => setInterval(() => {}, 1000))
}
if (argv[0] === '--acp') await (await import('./fake-acp.mjs')).default(dir, argv)
const scenario = existsSync(join(dir, 'scenario')) ? readFileSync(join(dir, 'scenario'), 'utf8') : 'ok'
const stdin = readFileSync(0, 'utf8')
const record = { argv, stdin, cwd: process.cwd(), cwdFiles: readdirSync('.'), env: process.env, pid: process.pid, tempFile: join(tmpdir(), 'qoder-temp') }
writeFileSync(record.tempFile, 'x')
leaveTraces(dir, stdin)
const say = message => process.stdout.write(JSON.stringify(message) + '\n')
// 与 CLI 1.2.6 相同：--tools "" 关不掉这四个，要用 --disallowed-tools 拒绝。
const denied = (argv[argv.indexOf('--disallowed-tools') + 1] ?? '').split(',')
const leftover = ['ImageUnderstand', 'mcp_call', 'mcp_get', 'mcp_list'].filter(name => !denied.includes(name))
const init = extra => say({ type: 'system', subtype: 'init', tools: leftover, mcp_servers: [], permissionMode: 'dontAsk', ...extra })
const reply = text => say({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
const good = text => say({ type: 'result', subtype: 'success', is_error: false, result: text })
const bad = code => say({ type: 'result', subtype: 'error_during_execution', errors: ['raw SECRET-DETAIL'], ...(code ? { error_code: code } : {}) })
const hang = () => setInterval(() => {}, 1000)
const save = () => writeFileSync(join(dirname(dir), 'record.json'), JSON.stringify(record))

process.stderr.write('stderr SECRET-DETAIL\n')
if (scenario === 'grandchild') {
  record.grandchild = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' }).pid
}
save()
if (scenario === 'ok') { init(); reply('答案 42'); good('答案 42') }
else if (scenario === 'noise') { process.stdout.write('not json\n\n'); init(); say({ type: 'later' }); process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'no newline' })) }
else if (scenario === 'lingers') { init(); good('done'); hang() }
else if (scenario === 'hang' || scenario === 'grandchild') { init(); hang() }
else if (scenario === 'stubborn') { process.on('SIGTERM', () => {}); init(); hang() }
else if (scenario === 'tools') { init({ tools: ['Bash'] }); hang() }
else if (scenario === 'mcp') { init({ mcp_servers: [{ name: 'mine', status: 'connected' }] }); hang() }
else if (scenario === 'bypass') { init({ permissionMode: 'bypassPermissions' }); hang() }
else if (scenario === 'tool-use') { init(); say({ type: 'assistant', message: { content: [{ type: 'tool_use', id: '1', name: 'Bash', input: {} }] } }); hang() }
else if (scenario === 'flood') { init(); const block = 'x'.repeat(65536); const pump = () => { while (process.stdout.write(block)); process.stdout.once('drain', pump) }; pump() }
else if (scenario === 'empty') { init(); good('  ') }
else if (scenario === 'soft-error') { init(); say({ type: 'result', subtype: 'success', is_error: true, result: 'SECRET-DETAIL', error_code: 118 }) }
else if (scenario.startsWith('code:')) { init(); bad(Number(scenario.slice(5))); process.exitCode = 1 }
else if (scenario === 'unknown') { init(); bad() }
else if (scenario === 'signed-out') { process.stderr.write('\u001b[31mNot logged in · Please run /login\u001b[0m\n'); process.exitCode = 1 } // CLI 1.2.6 的实际表现
else if (scenario.startsWith('exit:')) process.exitCode = Number(scenario.slice(5))
