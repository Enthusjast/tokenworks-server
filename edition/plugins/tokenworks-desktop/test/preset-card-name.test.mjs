import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

// client.js 依赖界面库，这里只取出这一个函数来测。
const source=readFileSync(new URL('../src/client.js',import.meta.url),'utf8')
const line=source.split('\n').find(text=>text.startsWith('export const presetCardName='))
const presetCardName=new Function(`${line.replace('export const','const')};return presetCardName`)()

test('preset cards drop the bracketed source that the group heading already states',()=>{
  const names=JSON.parse(readFileSync(new URL('../../../distribution.json',import.meta.url),'utf8')).agentPresets.map(row=>row.name)
  assert.deepEqual(names.map(presetCardName),['标准模式','科研模式','教学模式','学习模式'])
  assert.equal(presetCardName('Standard (TokenWorks)'),'Standard')
  assert.equal(presetCardName('标准模式（DeepSeek）'),'标准模式（DeepSeek）')
  assert.equal(presetCardName('我的（词元工坊）模式'),'我的（词元工坊）模式')
})

test('school presets still copy the official standard mode, whose guide their cards borrow',()=>{
  const presets=JSON.parse(readFileSync(new URL('../../../distribution.json',import.meta.url),'utf8')).agentPresets
  for(const row of presets){
    assert.ok(row.id.startsWith('ustc-'),row.id)
    assert.equal(row.base,'standard',`${row.id} 不再复制标准模式时，要给它单独的模式说明（client.js 的 guideOf）`)
  }
  assert.match(source,/guideOf:id=>id\.startsWith\('ustc-'\)\?'standard':undefined/)
})
