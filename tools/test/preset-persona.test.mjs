import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { applyPresetPersona } from '../build/preset-persona.mjs'

const presets = JSON.parse(readFileSync(new URL('../../edition/distribution.json', import.meta.url), 'utf8')).agentPresets
const rows = [
  { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'You are a coding agent.' } },
  { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash' },
]

test('all four school presets carry the same English formula-formatting suffix', () => {
  for (const id of ['ustc-standard', 'ustc-research', 'ustc-teach', 'ustc-study']) {
    const preset = presets.find(row => row.id === id)
    assert.ok(preset, id)
    assert.equal(typeof preset.persona?.suffix, 'string', `${id} suffix`)
    assert.match(preset.persona.suffix, /never put the closing `\$\$`/i)
    assert.match(preset.persona.suffix, /line of its own/i)
    // The suffix is a prompt template: an unmatched `{{` would break assembly.
    assert.doesNotMatch(preset.persona.suffix, /\{\{/)
  }
  assert.equal(new Set(presets.map(row => row.persona?.suffix)).size, 1, 'one rule, kept identical')
})

test('persona override merges into the copied persona row only', () => {
  const suffix = presets.find(row => row.id === 'ustc-research').persona.suffix
  const merged = applyPresetPersona(rows, { suffix })
  assert.deepEqual(merged[0].config, { prefix: 'You are a coding agent.', suffix })
  assert.equal(merged[1], rows[1])
  assert.deepEqual(rows[0].config, { prefix: 'You are a coding agent.' })
})

test('without an override the copied rows stay untouched', () => {
  assert.equal(applyPresetPersona(rows, undefined), rows)
})
