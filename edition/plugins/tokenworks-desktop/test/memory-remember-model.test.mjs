import test from 'node:test'
import assert from 'node:assert/strict'
import {parseRememberResult,rememberRowState,undoRequest,summary} from '../src/memory-remember-model.js'

// 与 dsh-memory/lib/index.js 的 toolOutput 同一格式。
const output=(title,value)=>`<local_memory_result>\n${title}\n${JSON.stringify(value,null,2)}\n</local_memory_result>`
const stored=(extra={})=>({id:'mem_1',content:'用户喜欢简洁的回答',origin:'automatic',...extra})
const result=(text,extra={})=>({kind:'tool-result',content:[{type:'text',text}],isError:false,...extra})

test('reads the saved record from the memory tool output',()=>{
  assert.deepEqual(parseRememberResult(output('Memory saved.',{stored:stored(),merged:false,similarity:0})),
    {id:'mem_1',content:'用户喜欢简洁的回答',merged:false,explicit:false})
  assert.equal(parseRememberResult(output('Memory updated.',{stored:stored({origin:'explicit-user-request'}),merged:true})).explicit,true)
  for(const bad of [undefined,'','Memory saved.','<local_memory_result>\nx\n{oops\n</local_memory_result>',
    output('Memory saved.',{stored:{content:'no id'}})])assert.equal(parseRememberResult(bad),null)
})

test('row state: running, saved, merged, refused',()=>{
  assert.equal(rememberRowState({argsRaw:'{}'}).state,'running')
  assert.equal(rememberRowState(result(output('Memory saved.',{stored:stored(),merged:false}))).state,'saved')
  assert.equal(rememberRowState(result(output('Memory updated.',{stored:stored(),merged:true}))).state,'merged')
  const unreadable=rememberRowState(result('something else'))
  assert.deepEqual(unreadable,{state:'saved',record:null})
  const refused=rememberRowState(result('当前设置不允许从使用工具或外部来源的对话自动生成 Memory；用户明确要求记住时仍可保存。',{isError:true}))
  assert.equal(refused.state,'refused')
  assert.match(refused.reason,/不允许/)
  assert.equal(rememberRowState(result('',{isError:true,error:{name:'Error',code:'MEMORY_DISABLED'}})).reason,'MEMORY_DISABLED')
  assert.match(rememberRowState(result('',{isError:true,error:{name:'Error',code:'X',reason:'本地 Memory 当前已关闭。'}})).reason,/已关闭/)
})

test('undo forgets automatic memories and only deletes explicit ones',()=>{
  assert.deepEqual(JSON.parse(undoRequest({id:'mem_1',explicit:false})),{id:'mem_1',mode:'forget'})
  assert.deepEqual(JSON.parse(undoRequest({id:'mem_2',explicit:true})),{id:'mem_2',mode:'delete'})
})

test('summary flattens whitespace and truncates',()=>{
  assert.equal(summary('a\n  b'),'a b')
  assert.equal(summary('x'.repeat(130)),'x'.repeat(120)+'…')
})
