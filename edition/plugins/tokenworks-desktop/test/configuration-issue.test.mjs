import test from 'node:test'
import assert from 'node:assert/strict'
import {issueKey,issueText} from '../src/configuration-issue.js'

test('a failure names its cause and carries the code support needs',()=>{
  assert.equal(issueKey('invalid-content'),'invalidContent')
  for(const issue of ['invalid-cache','invalid-pending'])assert.equal(issueKey(issue),'damaged')
  for(const issue of ['invalid-state','unsafe-cache'])assert.equal(issueKey(issue),'unusable')
  assert.equal(issueKey('component-reused'),'invalid')
  assert.equal(issueText(key=>`<${key}>`,'invalid-state'),'<unusable>（<code>invalid-state）')
})
