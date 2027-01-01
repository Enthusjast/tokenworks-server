// 页面测试：用最小 React 替身核对“插件 → Antigravity”各状态、按钮、额度、模型开关、双语完整性及 Typert 契约一致。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

let client
const any = new Proxy(() => any, { get: () => any })
const h = (type, props, ...children) => typeof type === 'function' ? type({ ...props, children }) : { type, props: props ?? {}, children: children.flat() }
globalThis.window = {
  __ModuleLoader__: {
    load: ({ id, factory }) => {
      client = {
        id,
        ...factory(name => ({
          react: { createElement: h },
          zod: { z: any },
          '@deepseek-ai/dsh-client-ui-primitives': {
            Button: props => ({ type: 'button', props, children: props.children }),
            Switch: props => ({ type: 'switch', props, children: [] }),
            StateDot: ({ state }) => ({ type: 'dot', props: { state }, children: [] }),
          },
        })[name]),
      }
    },
  },
}
await import('../lib/client.js')

const walk = (node, found = []) => {
  if (node && typeof node === 'object') {
    found.push(node)
    if (Array.isArray(node.children)) node.children.forEach(child => walk(child, found))
  }
  return found
}

const draw = (now, more = {}) => {
  const clicked = []
  const actions = Object.fromEntries(
    ['signIn', 'signInWithTerminal', 'turnOff', 'check', 'copy', 'refreshQuota', 'refreshModels', 'agree', 'decline', 'install']
      .map(name => [name, () => clicked.push(name)]),
  )
  actions.setModel = (...values) => clicked.push(values)
  const nodes = walk(client.AntigravityView({
    t: key => { assert.ok(client.texts.en[key], `missing en text: ${key}`); return key },
    now,
    actions,
    ...more,
  }))
  return {
    nodes,
    clicked,
    buttons: nodes.filter(node => node.type === 'button'),
    words: nodes.flatMap(node => node.children ?? []).filter(child => typeof child === 'string'),
  }
}

test('Web 登录页使用新标签打开授权链接，并保留终端和取消操作', () => {
  const loginURL = 'https://accounts.google.com/o/oauth2/auth?state=test'
  const page = draw({ state: 'signing', via: 'browser', link: true, loginURL })
  const link = page.nodes.find(node => node.props?.href === loginURL)
  assert.equal(link.props.rel, 'noopener noreferrer')
  assert.equal(link.props.target, '_blank')
  assert.deepEqual(page.buttons.map(button => button.children[0]), ['switchToTerminal', 'cancel'])
})

for (const [name, now, words, buttons, clicks] of [
  ['missing (no installer)', { state: 'missing', signedIn: false }, ['missingTitle', 'missingManualText', 'install'], ['check'], ['check']],
  ['missing (with installer)', { state: 'missing', signedIn: false, install: { version: '1.6.6', size: 100 } }, ['missingTitle', 'missingText', 'install'], ['installNow', 'check'], ['install', 'check']],
  ['off', { state: 'off', signedIn: false }, ['offTitle', 'offText', 'noticeTitle', 'noticeScope', 'noticeSent', 'noticeDegraded', 'noticeTerms', 'terms'], ['signIn', 'useTerminal'], ['signIn', 'signInWithTerminal']],
  ['off after signInFailed', { state: 'off', signedIn: false, signInFailed: true }, ['offTitle', 'offText', 'signInFailed', 'noticeTitle'], ['signIn', 'useTerminal'], ['signIn', 'signInWithTerminal']],
  ['signing with command', { state: 'signing', openedInTerminal: false, command: "sh '/tmp/x'" }, ['signingTitle', 'commandText', "sh '/tmp/x'"], ['copy', 'openAgain', 'cancel'], ['copy', 'signInWithTerminal', 'turnOff']],
  ['expired', { state: 'expired', signedIn: false }, ['expiredTitle', 'expiredText', 'noticeTitle'], ['signInAgain', 'useTerminal', 'turnOff'], ['signIn', 'signInWithTerminal', 'turnOff']],
  ['on', { state: 'on', running: false, models: [] }, ['onTitle', 'onText', 'turnOffHint', 'noModels'], ['reading', 'refreshModels', 'turnOff'], ['refreshQuota', 'refreshModels', 'turnOff']],
  ['answering', { state: 'on', running: true, models: [] }, ['runningTitle', 'runningText'], ['reading', 'refreshModels', 'turnOff'], ['refreshQuota', 'refreshModels', 'turnOff']],
]) {
  test(`page: ${name}`, () => {
    const page = draw(now)
    for (const word of words) assert.ok(page.words.includes(word), `missing ${word}`)
    assert.deepEqual(page.buttons.map(b => b.children[0]), buttons)
    page.buttons.forEach(b => b.props.onClick())
    assert.deepEqual(page.clicked, clicks)
  })
}

test('page: model switches, consent notice, and quota rendering (ok & unavailable)', () => {
  const models = [
    { id: 'gemini-4-neon', name: 'Gemini Neon', enabled: true, efforts: [{ id: 'low', name: 'Low' }] },
    { id: 'gemini-4-hydrogen', name: 'Gemini Hydrogen', enabled: false },
  ]
  const page = draw({ state: 'on', running: false, models, agreed: true }, {
    quota: {
      status: 'ok',
      groups: [{ name: 'Gemini Models', buckets: [{ id: 'g-5h', window: '5h', remainingFraction: 0.9 }] }],
    },
  })
  const switches = page.nodes.filter(node => node.type === 'switch')
  assert.deepEqual(switches.map(s => [s.props.label, s.props.checked]), [['Gemini Neon', true], ['Gemini Hydrogen', false]])
  switches[1].props.onChange(true)
  assert.deepEqual(page.clicked, [['gemini-4-hydrogen', true]])
  assert.ok(page.words.includes('Gemini Models'))
  assert.ok(page.words.includes('effortHint'))

  const unavail = draw({ state: 'on', running: false, models, agreed: true }, { quota: { status: 'unavailable', groups: [] } })
  assert.ok(unavail.words.includes('quotaFailed'))

  const asking = draw({ state: 'on', running: false, models, agreed: false }, { asking: 'gemini-4-hydrogen' })
  assert.ok(asking.words.includes('agreeTitle'))
  asking.buttons.filter(b => ['agree', 'notNow'].includes(b.children[0])).forEach(b => b.props.onClick())
  assert.deepEqual(asking.clicked, ['agree', 'decline'])
})

test('page: bilingual zh/en keys are complete and Typert descriptors match host schemas', () => {
  assert.deepEqual(Object.keys(client.texts.zh).sort(), Object.keys(client.texts.en).sort())
  const hostText = readFileSync(new URL('../lib/typert-schemas.js', import.meta.url), 'utf8')
  for (const d of client.descriptors) {
    assert.ok(hostText.includes(`'${d.method}'`), `method ${d.method} missing in typert-schemas.js`)
  }
  // These names become RemoteNamespaceService methods; 'install' is reserved by the gateway.
  assert.ok(client.descriptors.some(d => d.method === 'installCli'))
  assert.ok(!client.descriptors.some(d => d.method === 'install'))
})
