import {randomUUID} from 'node:crypto'
import {copyFile,mkdir,realpath} from 'node:fs/promises'
import {join,relative,isAbsolute} from 'node:path'
import {officeSpec} from './office-spec.js'

// Keep native subcalls in the original Agent, admission set and parent call.
// DSH 0.3 (rc.1) changed the shared pipeline: the source argument is required
// and resolves by the call's model step (toolStep), and a nested call's parent
// is {token, host} (upgrade guides tool-call-parent, exec-host-rename). The
// 0.2.2-rc.5 base has tools.executable and takes parent as the bare token.
// Build both shapes from the enclosing execution so either base runs the
// subcall under the same Agent, admission and parent.
export function subcallSource(ctx) {
  if(typeof ctx.tools.executable==='function')return {get:(name,scope,toolSet)=>ctx.tools.executable(name,scope,toolSet)}
  return {get:(name,scope,toolStep)=>{
    const entry=ctx.tools.get(name,scope)
    return entry!==undefined&&(toolStep?.declares?.(entry)??true)?entry:undefined
  }}
}
export function subcallInput(ctx,execution) {
  if(typeof ctx.tools.executable==='function')return {parent:execution.token,toolSet:execution.toolSet}
  return {parent:{token:execution.token,host:execution.host},...(execution.toolStep?{toolStep:execution.toolStep}:{})}
}
async function invokeOfficeTool(ctx,input) {
  const {ToolExecutionPipeline}=await import('@deepseek-ai/dsh-tools/pipeline')
  const pipeline=new ToolExecutionPipeline(ctx,subcallSource(ctx))
  const prepared=await pipeline.prepare(input)
  const outcome=prepared.kind==='dispatch'?await pipeline.dispatch(prepared.exec):prepared
  return pipeline.complete(prepared.exec,outcome)
}

const officeNames={docx:'office_document',xlsx:'office_spreadsheet',pptx:'office_presentation'}

// A global registration hidden from this Agent is still a governed route.
// Persist the selected route before the export, including on failure.
export function usesOfficeTools(ctx,format,execution) {
  const name=officeNames[format]
  return Boolean(name&&execution?.agent&&(ctx.tools?.get(name,execution.agent)||ctx.tools?.get(name)))
}

// Reuse the optional host Office skills through their governed tools. Never
// locate Python, install packages or bypass a rejected tool execution here.
export async function exportWithOfficeTools(ctx,artifact,directory,format,{execution,signal,invoke=invokeOfficeTool}={}) {
  const name=officeNames[format]
  if(!name||!execution?.agent||!ctx.tools?.get(name,execution.agent))throw new Error('当前会话无权使用此 Office 工具，请检查工具权限')
  const spec=officeSpec(artifact)
  const call=async arguments_=>{
    signal?.throwIfAborted()
    const result=await invoke(ctx,{callId:randomUUID(),rootCallId:execution.rootCallId,...subcallInput(ctx,execution),agent:execution.agent,signal:signal??execution.signal,name,arguments:arguments_})
    if(result.isError)throw new Error(result.error?.message||'Office 文件生成未获批准或未完成')
    for(const context of result.additionalContexts||[])execution.deferContext?.(context)
    if(result.concludesTurn)execution.concludeTurn?.()
    return {value:result.value,report:JSON.parse(result.value.reportJSON)}
  }
  const output=`.studio/office/${artifact.id}-${randomUUID().slice(0,8)}.${format}`
  const created=await call({action:'create',output_path:output,spec_json:JSON.stringify(spec)})
  if(created.report.ok!==true||created.value.relativePath!==output)throw new Error('Office 工具未返回预期成果')
  const validation=await call({action:'validate',input_path:output})
  if(validation.report.valid!==true)throw new Error('Office 文件结构验证未通过')
  const inspected=await call({action:'inspect',input_path:output})
  if(inspected.report.ok!==true)throw new Error('Office 文件读取验证未通过')
  const root=await ctx.fs.resolve('.',{cwd:execution.agent.session.header.cwd,signal})
  const source=await ctx.fs.resolve(output,{cwd:execution.agent.session.header.cwd,signal})
  const rootPath=await realpath(ctx.fs.processPath(root)),sourcePath=await realpath(ctx.fs.processPath(source)),rel=relative(rootPath,sourcePath)
  if(isAbsolute(rel)||rel==='..'||rel.startsWith('..\\')||rel.startsWith('../'))throw new Error('Office 输出超出当前工作区')
  await mkdir(directory,{recursive:true})
  const path=join(directory,`${artifact.id}.${format}`)
  await copyFile(sourcePath,path)
  return {format,path,fileName:`${artifact.id}.${format}`,provider:'office-tools',workspacePath:output,validation:validation.report.summary||{valid:true},...(format==='pptx'?{pageCount:created.report.slide_count,sourcePages:created.report.source_pages,adaptations:created.report.adaptations}:{})}
}
