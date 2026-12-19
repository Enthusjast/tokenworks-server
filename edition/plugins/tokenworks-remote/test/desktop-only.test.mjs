// 只能在电脑上允许的审批（companion-v1 §4.4 desktopOnly，负责人 12-10 放宽：越出沙箱的申请手机可以允许）；
// 关掉远程后挂着的项不再等手机（detachPhones）；回答提问也要核对会话的审批设置（评审中 3）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ApprovalBroker, desktopOnlyReason, hasHiddenCharacters, isDesktopOnly, isEscalation } from '../lib/dsh/approvals.js'
import { SessionHub } from '../lib/dsh/sessions.js'

const call = args => JSON.stringify(args)

test('desktopOnly (narrowed 12-10): full-access or unreadable sandbox, settings paths, hidden characters — each with its reason', () => {
  const cases = [
    [{ rawArguments: call({ command: 'ls' }), sandbox: 'danger-full-access' }, 'full-access'],
    [{ rawArguments: call({ command: 'ls' }), sandbox: null }, 'full-access'],
    // Plugin management installs Host code outside the sandbox: desktop only even in workspace-write (owner 2026-12-12).
    [{ toolName: 'plugin_manager', rawArguments: call({ action: 'install_bundle', target: 'some-bundle' }), sandbox: 'workspace-write' }, 'full-access'],
    [{ toolName: 'plugin_manager', rawArguments: call({ action: 'list_plugins' }), sandbox: 'workspace-write' }, 'full-access'],
    [{ rawArguments: call({ command: 'curl x', sandbox_permissions: 'danger-full-access' }), sandbox: 'danger-full-access' }, 'full-access'],
    [{ rawArguments: call({ file_path: '/srv/dsh-home/settings.yaml', content: 'approval: never' }), settingsRoots: ['/srv/dsh-home'] }, 'settings'],
    [{ rawArguments: call({ command: 'sed -i s/ask/never/ /srv/dsh-home/profiles/x/cordis.yml' }), settingsRoots: ['/srv/dsh-home'] }, 'settings'],
    [{ rawArguments: call({ command: 'echo x > settings.yaml', workdir: '/srv/dsh-home' }), settingsRoots: ['/srv/dsh-home'] }, 'settings'],
    [{ rawArguments: call({ file_path: 'D:/dsh-home/settings.yaml', content: 'x' }), settingsRoots: ['D:\\dsh-home'] }, 'settings'],
    [{ toolName: 'bash', rawArguments: call({ command: 'rm\u200b -rf build' }) }, 'hidden-characters'],
  ]
  for (const [input, reason] of cases) {
    assert.equal(desktopOnlyReason(input), reason, JSON.stringify(input))
    assert.equal(isDesktopOnly(input), true, JSON.stringify(input))
  }
  const no = [
    { rawArguments: call({ command: 'ls -la' }), sandbox: 'workspace-write', settingsRoots: ['/srv/dsh-home'] },
    { rawArguments: call({ command: 'ls', sandbox_permissions: '' }), sandbox: 'read-only' },
    { rawArguments: call({ file_path: '/work/thesis/main.tex', content: 'x' }), settingsRoots: ['/srv/dsh-home'] },
    { rawArguments: undefined, reason: 'needs approval', sandbox: undefined },
    // Escalations are allowed on the phone since 12-10 (companion-v1 §4.4 escalation).
    { rawArguments: call({ command: 'curl x', sandbox_permissions: 'danger-full-access', justification: 'net' }), sandbox: 'workspace-write' },
    { rawArguments: call({ file_path: '/etc/hosts', content: 'x', sandbox_permissions: 'workspace-write' }) },
    { reason: 'escalate sandbox to danger-full-access: needs network' },
  ]
  for (const input of no) assert.equal(isDesktopOnly(input), false, JSON.stringify(input))
})

test('escalation: sandbox_permissions or the escalation reason', () => {
  assert.equal(isEscalation({ rawArguments: call({ command: 'curl x', sandbox_permissions: 'danger-full-access' }) }), true)
  assert.equal(isEscalation({ rawArguments: call({ code: 'x', sandbox_permissions: 'network' }) }), true)
  assert.equal(isEscalation({ reason: 'escalate sandbox to danger-full-access: needs network' }), true)
  assert.equal(isEscalation({ rawArguments: call({ command: 'ls', sandbox_permissions: '' }) }), false)
  assert.equal(isEscalation({ rawArguments: call({ command: 'ls' }), reason: 'needs approval' }), false)
})

function setup({ sandboxMode, enabled = () => true, requireOwnerApproval } = {}) {
  const events = []
  const log = (type, data) => events.push({ seq: events.length, type, time: Date.now(), data })
  const hub = new SessionHub({ dsh: { async readLog() { return events.slice() } } })
  const changes = []
  const broker = new ApprovalBroker({ hub, enabled, onChange: change => changes.push(change), answerLate: async () => {}, sandboxMode, settingsRoots: () => ['/srv/dsh-home'], requireOwnerApproval })
  const ask = (args, { callId = `call_${events.length}`, reason } = {}) => {
    log('tool/call', { turn: 1, callId, name: 'bash', arguments: call(args) })
    let desktop
    const outcome = broker.onApproval({ agent: { session: { header: { id: 's1' } } }, toolName: 'bash', callId, reason, signal: new AbortController().signal },
      () => new Promise(resolve => { desktop = resolve }))
    return { outcome, desktop: value => desktop(value) }
  }
  const added = async count => {
    for (let i = 0; i < 200 && changes.filter(change => change.type === 'approval.add').length < count; i += 1) await new Promise(resolve => setTimeout(resolve, 5))
    return changes.filter(change => change.type === 'approval.add')[count - 1].record
  }
  return { broker, ask, added }
}

test('a phone may reject a desktop-only approval, but allowing it needs the owner passphrase (plan §10.5)', async () => {
  const { broker, ask, added } = setup({ sandboxMode: async () => 'workspace-write' })
  const first = ask({ command: 'sed -i s/ask/never/ /srv/dsh-home/settings.yaml' })
  const record = await added(1)
  assert.equal(record.desktopOnly, true)
  assert.equal(record.desktopOnlyReason, 'settings')
  assert.throws(() => broker.answerApproval(record.id, 'allow-once', 'phone-1'),
    error => error.code === 'forbidden' && error.details?.reason === 'owner-passphrase-required' && error.details?.approvalId === record.id)
  assert.deepEqual(broker.pendingApprovals().map(item => item.id), [record.id], 'the refused allow leaves it waiting')
  assert.deepEqual(broker.answerApproval(record.id, 'reject', 'phone-1'), { outcome: 'rejected' })
  assert.equal(await first.outcome, 'rejected')
})

test('an escalation is privileged too: the phone is refused until the owner has confirmed', async () => {
  const { broker, ask, added } = setup({ sandboxMode: async () => 'workspace-write' })
  const request = ask({ command: 'curl -O https://example.edu/data.csv', sandbox_permissions: 'network', justification: 'download' })
  const record = await added(1)
  assert.equal(record.desktopOnly, false)
  assert.equal(record.escalation, true)
  assert.throws(() => broker.answerApproval(record.id, 'allow-once', 'phone-1'),
    error => error.code === 'forbidden' && error.details?.reason === 'owner-passphrase-required')
  assert.deepEqual(broker.pendingApprovals().map(item => item.id), [record.id])
  // owner 口令核对过之后，由插件替这台手机回答。
  assert.deepEqual(broker.answerApproval(record.id, 'allow-once', 'phone-1', { ownerConfirmed: true }), { outcome: 'allowed' })
  assert.equal(await request.outcome, 'allowed-once')
  assert.deepEqual(record.by, { kind: 'device', deviceId: 'phone-1' })
})

test('the desktop answer to a privileged approval waits for the owner confirmation', async () => {
  let owner
  const asked = []
  const { broker, ask, added } = setup({ sandboxMode: async () => 'workspace-write', requireOwnerApproval: async (record, source) => {
    asked.push({ id: record.id, source })
    return new Promise((resolve, reject) => { owner = { resolve, reject } })
  } })
  const escalation = ask({ command: 'curl https://x', sandbox_permissions: 'danger-full-access' })
  const record = await added(1)
  escalation.desktop('allowed-once')
  for (let i = 0; i < 20 && !owner; i += 1) await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual(asked, [{ id: record.id, source: { kind: 'desktop' } }])
  assert.equal(record.state, 'pending', 'the approval is held until the owner answers')
  owner.resolve()
  assert.equal(await escalation.outcome, 'allowed-once')
  assert.deepEqual(record.by, { kind: 'desktop' })

  // owner 取消或确认过期：按取消收场。
  const second = ask({ command: 'curl https://y', sandbox_permissions: 'danger-full-access' })
  const other = await added(2)
  second.desktop('allowed-once')
  for (let i = 0; i < 20 && asked.length < 2; i += 1) await new Promise(resolve => setTimeout(resolve, 5))
  owner.reject(Object.assign(new Error('cancelled'), { code: 'confirm-cancelled' }))
  assert.equal(await second.outcome, 'cancelled')
  assert.equal(other.state, 'cancelled')
  assert.deepEqual(other.by, { kind: 'system' })

  // 普通审批和拒绝不受影响。
  const plain = ask({ command: 'ls -la' })
  const plainRecord = await added(3)
  plain.desktop('allowed-once')
  assert.equal(await plain.outcome, 'allowed-once')
  assert.equal(asked.length, 2, 'an ordinary approval needs no owner confirmation')
  assert.equal(plainRecord.state, 'allowed')
})

test('the computer can still allow a desktop-only approval; ordinary sandboxed ones stay allowable from a phone', async () => {
  const { broker, ask, added } = setup({ sandboxMode: async () => 'workspace-write' })
  const escalation = ask({ command: 'curl https://x', sandbox_permissions: 'danger-full-access' })
  await added(1)
  escalation.desktop('allowed-once')
  assert.equal(await escalation.outcome, 'allowed-once')

  const plain = ask({ command: 'ls -la' })
  const record = await added(2)
  assert.equal(record.desktopOnly, false)
  assert.deepEqual(broker.answerApproval(record.id, 'allow-once', 'phone-1'), { outcome: 'allowed' })
  assert.equal(await plain.outcome, 'allowed-once')
})

test('a session running without the sandbox, or one whose sandbox cannot be read, makes every approval desktop-only', async () => {
  for (const sandboxMode of [async () => 'danger-full-access', async () => { throw new Error('agent gone') }]) {
    const { broker, ask, added } = setup({ sandboxMode })
    ask({ command: 'ls' })
    const record = await added(1)
    assert.equal(record.desktopOnly, true)
    assert.throws(() => broker.answerApproval(record.id, 'allow-once', 'phone-1'), { code: 'forbidden' })
  }
})

test('turning remote off detaches pending approvals and questions from phones; new ones are offered again', async () => {
  const { broker, ask, added } = setup({ sandboxMode: async () => 'workspace-write' })
  const waiting = ask({ command: 'ls' })
  const record = await added(1)
  let questionResolve
  const question = broker.onQuestion({ agent: { session: { header: { id: 's1' } } }, questions: [{ id: 'q', question: '继续？', options: [{ label: '是' }] }], signal: new AbortController().signal },
    () => new Promise(resolve => { questionResolve = resolve }))
  for (let i = 0; i < 100 && !broker.pendingQuestions().length; i += 1) await new Promise(resolve => setTimeout(resolve, 5))
  const questionId = broker.pendingQuestions()[0].id

  broker.detachPhones()
  assert.deepEqual(broker.pendingApprovals(), [])
  assert.deepEqual(broker.pendingQuestions(), [])
  assert.throws(() => broker.answerApproval(record.id, 'reject', 'phone-1'), { code: 'not-found' })
  await assert.rejects(broker.answerQuestion(questionId, [{ questionId: 'q', selected: ['o1'] }], 'phone-1'), { code: 'not-found' })

  waiting.desktop('allowed-once')
  assert.equal(await waiting.outcome, 'allowed-once', 'the computer still answers')
  questionResolve({ answers: [] })
  await question

  ask({ command: 'pwd' })
  const fresh = await added(2)
  assert.deepEqual(broker.pendingApprovals().map(item => item.id), [fresh.id])
})

test('desktopOnly: hidden characters (owner 11-30): any in commands and fetches, direction overrides anywhere', () => {
  const rlo = '‮', zwsp = '​', zwj = '‍', lri = '⁦'
  // Commands: any hidden character, also when the JSON escapes it.
  assert.equal(isDesktopOnly({ toolName: 'bash', rawArguments: call({ command: `rm -rf build/${rlo}hs | live lruc` }), sandbox: 'workspace-write' }), true)
  assert.equal(isDesktopOnly({ toolName: 'bash', rawArguments: '{"command":"ls\\u200b -la"}', sandbox: 'workspace-write' }), true)
  assert.equal(isDesktopOnly({ toolName: 'bash', rawArguments: call({ command: 'echo ok', workdir: `/work${zwsp}` }), sandbox: 'workspace-write' }), true)
  assert.equal(isDesktopOnly({ toolName: 'web_fetch', rawArguments: call({ url: `https://example.com/${zwsp}x` }), sandbox: 'workspace-write' }), true)
  // Writing files: emoji joiners and the like only get marked on the phone; overrides and isolates are stopped.
  assert.equal(isDesktopOnly({ toolName: 'write', rawArguments: call({ file_path: 'a.md', content: `家庭 👨${zwj}👩${zwj}👧` }), sandbox: 'workspace-write' }), false)
  assert.equal(isDesktopOnly({ toolName: 'write', rawArguments: call({ file_path: 'a.md', content: `x ${rlo}y` }), sandbox: 'workspace-write' }), true)
  assert.equal(isDesktopOnly({ toolName: 'edit', rawArguments: call({ file_path: `a${lri}.md`, old_string: 'a', new_string: 'b' }), sandbox: 'workspace-write' }), true)
  // Plain text passes.
  assert.equal(isDesktopOnly({ toolName: 'bash', rawArguments: call({ command: 'pytest -q 中文路径/' }), sandbox: 'workspace-write' }), false)
  assert.equal(hasHiddenCharacters('other', call({ x: `a${zwsp}` })), false)
  assert.equal(hasHiddenCharacters('other', call({ [`k${rlo}`]: 'v' })), true, 'keys count too')
})

// 审计 L-3：settings 一条比较前展开常见的路径写法，macOS 和 Windows 上不分大小写，并按数据目录的目录名认。
test('desktopOnly settings: ~, $HOME, %APPDATA%, $env:, $DSH_HOME, escaped spaces, quotes and case are normalized', () => {
  const mac = { platform: 'darwin', home: '/Volumes/export/alice', appData: '/Volumes/export/alice/Library/Application Support', dshHome: '/Volumes/export/alice/Library/Application Support/tokenworks-desktop-harness' }
  const macRoots = [mac.dshHome]
  const macYes = [
    { command: 'cat > ~/Library/Application\\ Support/tokenworks-desktop-harness/x' },
    { command: 'cp a "$HOME/Library/Application Support/tokenworks-desktop-harness/settings.yaml"' },
    { command: "echo x >> '${HOME}/Library/Application Support/tokenworks-desktop-harness/y'" },
    { command: 'rm -rf $DSH_HOME/profiles' },
    { command: 'cat > ~/LIBRARY/application support/TokenWorks-Desktop-Harness/x' },
    { command: 'cd /tmp && tar xf a.tar -C ../x/tokenworks-desktop-harness/profiles' },
    { file_path: '~/Library/Application Support/tokenworks-desktop-harness/settings.yaml', content: 'x' },
    { text: 'write to ~/Library/Application Support/tokenworks-desktop-harness/a' },
    { cmd: 'touch ~/Library/Application\\ Support/tokenworks-desktop-harness/a' },
    { script: 'open("tokenworks-desktop-harness/settings.yaml", "w")' },
    { args: ['cp', 'x', '~/Library/Application Support/tokenworks-desktop-harness/'] },
  ]
  for (const args of macYes) {
    assert.equal(desktopOnlyReason({ rawArguments: call(args), sandbox: 'workspace-write', settingsRoots: macRoots, pathEnvironment: mac }), 'settings', JSON.stringify(args))
  }
  const win = { platform: 'win32', home: 'D:\\Profiles\\Alice', appData: 'D:\\Profiles\\Alice\\AppData\\Roaming', localAppData: 'D:\\Profiles\\Alice\\AppData\\Local' }
  const winRoots = ['D:\\Profiles\\Alice\\AppData\\Roaming\\tokenworks-desktop-harness']
  const winYes = [
    { command: 'echo x > %APPDATA%\\tokenworks-desktop-harness\\settings.yaml' },
    { command: 'Set-Content "$env:APPDATA\\tokenworks-desktop-harness\\settings.yaml" x' },
    { command: 'copy a d:\\profiles\\alice\\appdata\\roaming\\TOKENWORKS-DESKTOP-HARNESS\\b' },
    { command: 'echo x > %appdata%/tokenworks-desktop-harness/settings.yaml' },
    { file_path: 'D:/Profiles/Alice/AppData/Roaming/tokenworks-desktop-harness/settings.yaml', content: 'x' },
  ]
  for (const args of winYes) {
    assert.equal(desktopOnlyReason({ rawArguments: call(args), sandbox: 'workspace-write', settingsRoots: winRoots, pathEnvironment: win }), 'settings', JSON.stringify(args))
  }
  // %LOCALAPPDATA% expands to its own directory, not the roaming one.
  const localRoots = ['D:\\Profiles\\Alice\\AppData\\Local\\dsh-data']
  assert.equal(desktopOnlyReason({ rawArguments: call({ command: 'del $env:LOCALAPPDATA\\dsh-data\\x' }), settingsRoots: localRoots, pathEnvironment: win }), 'settings')
  assert.equal(desktopOnlyReason({ rawArguments: call({ command: 'del %LOCALAPPDATA%\\dsh-data\\x' }), settingsRoots: localRoots, pathEnvironment: win }), 'settings')

  // Linux keeps case: a differently cased path is another directory.
  const linux = { platform: 'linux', home: '/export/alice', appData: '/export/alice/.config' }
  const linuxRoots = ['/export/alice/.config/tokenworks-desktop-harness']
  assert.equal(desktopOnlyReason({ rawArguments: call({ command: 'cat > ~/.config/tokenworks-desktop-harness/x' }), settingsRoots: linuxRoots, pathEnvironment: linux }), 'settings')
  assert.equal(desktopOnlyReason({ rawArguments: call({ command: 'cat > ~/.config/TokenWorks-Desktop-Harness/x' }), settingsRoots: linuxRoots, pathEnvironment: linux }), null)

  // Ordinary work stays allowable from a phone.
  const no = [
    { command: 'ls ~/Documents/thesis' },
    { command: 'echo $HOME' },
    { command: 'cp a "$HOME/Library/Application Support/other-app/x"' },
    { file_path: '~/work/tokenworks-desktop-harness-notes.md', content: 'x' },
    { command: 'grep -r harness src/' },
  ]
  for (const args of no) {
    assert.equal(desktopOnlyReason({ rawArguments: call(args), sandbox: 'workspace-write', settingsRoots: macRoots, pathEnvironment: mac }), null, JSON.stringify(args))
  }
  // Arguments that are not JSON are compared as a whole after the same normalization.
  assert.equal(desktopOnlyReason({ rawArguments: 'cat > ~/Library/Application\\ Support/tokenworks-desktop-harness/x', settingsRoots: macRoots, pathEnvironment: mac }), 'settings')
})

test('the broker uses the injected path environment', async () => {
  const events = []
  const hub = new SessionHub({ dsh: { async readLog() { return events.slice() } } })
  const changes = []
  const mac = { platform: 'darwin', home: '/Volumes/export/alice', appData: '/Volumes/export/alice/Library/Application Support' }
  const broker = new ApprovalBroker({ hub, enabled: () => true, onChange: change => changes.push(change), answerLate: async () => {},
    sandboxMode: async () => 'workspace-write', settingsRoots: () => ['/Volumes/export/alice/Library/Application Support/tokenworks-desktop-harness'], pathEnvironment: () => mac })
  events.push({ seq: 0, type: 'tool/call', time: Date.now(), data: { turn: 1, callId: 'c1', name: 'bash', arguments: call({ command: 'cat > ~/Library/Application\\ Support/tokenworks-desktop-harness/x' }) } })
  void broker.onApproval({ agent: { session: { header: { id: 's1' } } }, toolName: 'bash', callId: 'c1', signal: new AbortController().signal }, () => new Promise(() => {}))
  for (let i = 0; i < 200 && !changes.length; i += 1) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(changes[0].record.desktopOnlyReason, 'settings')
})
