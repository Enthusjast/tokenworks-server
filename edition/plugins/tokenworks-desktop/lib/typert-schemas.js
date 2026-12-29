import {z} from 'zod'

export const packageName='@ustc/tokenworks-desktop'
const count=z.number().int().nonnegative()
const status=z.object({
  state:z.enum(['idle','current','ready','checking','available','downloading','importing','selecting','error','loading','confirming']),
  issue:z.string().nullable(),lastImport:z.enum(['verified','cancelled']).nullable(),revision:count,availableRevision:count,downloadedBytes:count,totalBytes:count,
  policy:z.enum(['stable','development']),hasConfiguration:z.boolean(),highestRevision:count,
  active:z.boolean(),consumersReady:z.boolean(),busy:z.boolean(),awaitingConfirmation:z.boolean(),restartRequired:z.boolean(),
}).strict()
const codec=(name,schema)=>({mode:'strict',typeSymbol:`${packageName}#${name}`,schema,create(){return this.schema}})
const updateDescriptors=['status','check','download','importOffline','importPath','selectPolicy','confirmStartup'].map(method=>({
  id:`${packageName}#tokenworksUpdates/${method}`,service:'tokenworksUpdates',namespace:'tokenworksUpdates',method,
  invocation:{kind:'direct'},
  // importPath（无头 Runtime）：路径由命令给出；校验仍在宿主里。
  parameters:method==='importPath'
    ?[{name:'path',wire:'path',source:'json',codec:codec('ImportPath',z.string().min(1).max(4096))},{name:'retryFailed',wire:'retryFailed',source:'json',codec:codec('RetryFailed',z.boolean())}]
    :['check','importOffline'].includes(method)?[{name:'retryFailed',wire:'retryFailed',source:'json',codec:codec('RetryFailed',z.boolean())}]:method==='selectPolicy'?[{name:'policy',wire:'policy',source:'json',codec:codec('ConfigurationPolicy',z.enum(['stable','development']))}]:[],
  result:codec('ConfigurationStatus',status),sourceLocation:{file:'edition/plugins/tokenworks-desktop/lib/configuration-service.js',line:1,column:1},
}))
// 工作区技能的确认（审计 A4，workspace-skills-service.js）。
const workspaceSkill=z.object({name:z.string().max(64),description:z.string().max(400),path:z.string().max(4096),
  sha256:z.string().regex(/^(?:[a-f0-9]{64})?$/),tooLarge:z.boolean(),shadows:z.boolean()}).strict()
const workspaceSkills=z.object({projectRoot:z.string().max(4096).nullable(),skills:z.array(workspaceSkill).max(200)}).strict()
const workspaceDescriptors=[['pending','sessionId','SessionId',z.string().min(1).max(256)],['allow','request','WorkspaceSkillApproval',z.string().min(2).max(65536)]].map(([method,name,type,schema])=>({
  id:`${packageName}#tokenworksWorkspaceSkills/${method}`,service:'tokenworksWorkspaceSkills',namespace:'tokenworksWorkspaceSkills',method,
  invocation:{kind:'direct'},parameters:[{name,wire:name,source:'json',codec:codec(type,schema)}],
  result:codec('WorkspaceSkills',workspaceSkills),sourceLocation:{file:'edition/plugins/tokenworks-desktop/lib/workspace-skills-service.js',line:1,column:1},
}))
const historyProgress={
  id:packageName+'#tokenworksHistoryIndex/progress',service:'tokenworksHistoryIndex',namespace:'tokenworksHistoryIndex',method:'progress',
  invocation:{kind:'direct'},parameters:[{name:'callId',wire:'callId',source:'json',codec:codec('HistoryToolCallId',z.string().min(1).max(512))}],
  result:codec('HistoryProgress',z.object({processed:count,total:count}).strict().nullable()),
  sourceLocation:{file:'edition/plugins/tokenworks-desktop/lib/index.js',line:1,column:1},
}
export const descriptors=[...updateDescriptors,...workspaceDescriptors,historyProgress]
