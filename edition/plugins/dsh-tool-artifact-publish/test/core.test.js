import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeArtifactRelativePath } from '../lib/core.js'

test('normalizes only project-relative artifact paths', () => {
  assert.equal(normalizeArtifactRelativePath('.ecnu-agent\\generated\\videos\\demo.mp4'), '.ecnu-agent/generated/videos/demo.mp4')
  assert.throws(() => normalizeArtifactRelativePath('C:\\outside.mp4'), /project-relative/)
  assert.throws(() => normalizeArtifactRelativePath('../outside.mp4'), /inside/)
})

test('rejects drive-relative, UNC and empty artifact paths', () => {
  for (const path of ['C:outside.txt', '//server/share/file', '', '.', '..', '\0']) assert.throws(() => normalizeArtifactRelativePath(path))
  assert.equal(normalizeArtifactRelativePath('video/../报告.pdf'), '报告.pdf')
})
