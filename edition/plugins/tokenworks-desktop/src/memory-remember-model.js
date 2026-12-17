// 「记忆」工具（memory_remember）在对话里的那一行：把工具结果读成界面要显示的状态（审计 2026-11-24 A5 的界面一半）。
// 纯函数，不依赖 React，便于单测。工具结果的格式见 dsh-memory/lib/index.js 的 toolOutput：
// <local_memory_result>\n<标题>\n<JSON>\n</local_memory_result>，JSON 是 core.remember 的返回值 {stored, merged, similarity}。

const OPEN='<local_memory_result>',CLOSE='</local_memory_result>'

/** 从工具结果文本里取出保存的记忆；读不出时返回 null，界面退回只显示状态。 */
export function parseRememberResult(text){
  if(typeof text!=='string')return null
  const start=text.indexOf(OPEN),end=text.lastIndexOf(CLOSE)
  if(start<0||end<=start)return null
  const body=text.slice(start+OPEN.length,end).trim()
  const brace=body.indexOf('{')
  if(brace<0)return null
  let value
  try{value=JSON.parse(body.slice(brace))}catch{return null}
  const stored=value?.stored
  if(!stored||typeof stored.id!=='string'||!stored.id||typeof stored.content!=='string')return null
  return {id:stored.id,content:stored.content,merged:value.merged===true,
    explicit:stored.origin==='explicit-user-request'}
}

/** 结果块（ToolResultNode）→ 行的状态。running：还没有结果；saved / merged：已保存；refused：没保存（策略拒绝或出错）。 */
export function rememberRowState(block){
  if(!block||!('kind' in block))return {state:'running'}
  const text=(block.content??[]).map(item=>item?.type==='text'?item.text:'').join('\n')
  if(block.isError||block.error)return {state:'refused',reason:refusalReason(text,block.error)}
  const record=parseRememberResult(text)
  if(!record)return {state:'saved',record:null}
  return {state:record.merged?'merged':'saved',record}
}

// 记忆插件拒绝时的中文原因（MemoryPolicyError 的消息）直接显示；其余只给错误码。
function refusalReason(text,error){
  const line=[String(text??''),String(error?.reason??'')].join('\n').split('\n').map(s=>s.trim()).find(s=>/[一-鿿]/.test(s))
  if(line)return line.length>160?line.slice(0,160)+'…':line
  return error?.code?String(error.code):''
}

/** 撤销：自动记下的用 forget，以后不会从旧对话里自动再记一次；用户明确要求记住的只删这一条。 */
export function undoRequest(record){
  return JSON.stringify({id:record.id,mode:record.explicit?'delete':'forget'})
}

/** 内容太长时在行里截断，完整内容在「设置 → 记忆」里看。 */
export function summary(content,max=120){
  const flat=String(content??'').replace(/\s+/g,' ').trim()
  return flat.length>max?flat.slice(0,max)+'…':flat
}

// 记忆服务在撤销后保留 30 秒可恢复（dsh-memory UNDO_DELETE_TTL_MS），界面略短一点，避免点了恢复却已过期。
export const RESTORE_WINDOW_MS=25_000
