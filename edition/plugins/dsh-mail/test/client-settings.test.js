import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../src/client/index.tsx', import.meta.url), 'utf8')
const dictionaries = await readFile(new URL('../src/client/locale.ts', import.meta.url), 'utf8')

test('one campus settings page, with private credentials and no custom server fields', () => {
  assert.equal(source.match(/slots\.register\(/g)?.length, 1)
  assert.match(source, /id: 'mail-assistant'/)
  assert.ok(source.indexOf('text.groupAccount') < source.indexOf('text.groupAccess'))
  assert.match(source, /SettingsSecretField/)
  assert.doesNotMatch(source, /smtpHost|imapHost|credentials\.resolve|localStorage/)
  assert.match(dictionaries, /每封邮件都需要你确认/)
  assert.match(dictionaries, /Every message requires your approval/)
})

test('settings use official forms and preserve explicit preferences and write permissions', () => {
  assert.match(source, /configForms\.get\(NS\)/)
  assert.match(source, /useSyncExternalStore\(/)
  assert.match(source, /form\.mutate\(.*snapshot\.revision\)/)
  assert.match(source, /disabled: !writable/)
  assert.match(source, /rows\[PASSWORD_REF\]\.writable === true/)
  assert.doesNotMatch(source, /remote\.settings|settings\.replace|settings\.describe/)
})
