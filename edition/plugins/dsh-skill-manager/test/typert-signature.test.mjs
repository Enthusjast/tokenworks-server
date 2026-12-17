import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('remote methods keep SRC-compatible identifier parameters', async () => {
  const source = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
  for (const signature of ['list()', 'create(input)', 'importDirectory(sourcePath)', 'trashPersonalSkill(name)']) {
    assert.match(source, new RegExp(signature.replace(/[()]/gu, '\\$&'), 'u'))
  }
  // Only exported Remote signatures are compiled; internal callbacks are not.
  for (const method of ['list', 'create', 'importDirectory', 'trashPersonalSkill']) {
    const parameters = new RegExp(`${method}\\(([^)]*)\\)`, 'u').exec(source)[1]
    assert.match(parameters, /^(?:[A-Za-z_$][\w$]*(?:,\s*[A-Za-z_$][\w$]*)*)?$/u)
  }
})
