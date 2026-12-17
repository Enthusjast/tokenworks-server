// 工作区技能的确认（审计 2026-11-24 A4）：界面按会话问「这个文件夹里还有哪些技能等你允许」，用户点「允许」后记下来。
// 项目文件夹和技能清单都由宿主按会话的工作目录重新扫描得出，不采信界面传来的路径；
// 只接受当前确实存在、名字和内容指纹都对得上的技能。允许后通知各预设里的技能提供方刷新目录。
import {Remote,TypertRemoteService} from '@deepseek-ai/dsh-typert-protocol'
import {WORKSPACE_SKILLS_DECIDED} from '@chatecnu-work/dsh-skill-control-native'
import {WorkspaceSkillApprovals,approvalStorePath,invalidateWorkspaceCatalogs} from '@chatecnu-work/dsh-skill-control-native/workspace-approval'
import {scanWorkspaceSkills} from '@chatecnu-work/dsh-skill-control-native/workspace-scan'

const initializers=[]
const SESSION_ID=/^[^\x00-\x1f]{1,256}$/u
const empty=()=>({projectRoot:null,skills:[]})

export default class WorkspaceSkillsService extends TypertRemoteService {
  static inject=['sessionQuery']
  constructor(ctx,options) {
    super(ctx,'tokenworksWorkspaceSkills')
    for (const initialize of initializers) initialize.call(this)
    this.home=options.home
    this.bundledSkillDir=options.bundledSkillDir
    this.approvals=new WorkspaceSkillApprovals(approvalStorePath(options.home))
  }

  // 与官方 SessionSkillCatalog 取工作目录的办法相同。
  async cwdOf(sessionId) {
    if (typeof sessionId!=='string'||!SESSION_ID.test(sessionId)) throw new Error('Invalid session id')
    let cwd
    let observation
    try {
      observation=await this.ctx.sessionQuery.observeSession(sessionId)
      cwd=observation.projections?.values?.workingDirectory??observation.header?.cwd
    } catch { return undefined }
    finally { try { observation?.[Symbol.dispose]?.() } catch { /* 释放失败不影响结果 */ } }
    const live=this.ctx.get('agents')?.get(sessionId)
    const directory=this.ctx.get('workingDirectory')
    if (live!==undefined&&directory) {
      try { cwd=await directory.ensure(live,AbortSignal.timeout(10000)) } catch { /* 用记录里的工作目录 */ }
    }
    return cwd??directory?.defaultDirectory
  }

  async scan(sessionId) {
    const cwd=await this.cwdOf(sessionId)
    if (!cwd) return empty()
    return scanWorkspaceSkills(this.ctx,{cwd,home:this.home,bundledSkillDir:this.bundledSkillDir})
  }

  /** 这个会话的工作目录里等待允许的工作区技能。 */
  async pending(sessionId) {
    const scanned=await this.scan(sessionId)
    const skills=scanned.skills.filter(skill=>!skill.allowed&&(skill.sha256||skill.tooLarge)).map(({name,description,path,sha256,tooLarge,shadows})=>({name,description,path,sha256:sha256||'',tooLarge:tooLarge===true,shadows}))
    return {projectRoot:skills.length?scanned.projectRoot:null,skills}
  }

  /** 允许。request: JSON {sessionId, skills:[{name, sha256}]}；返回允许后仍在等待的技能。 */
  async allow(request) {
    let input
    try { input=JSON.parse(request) } catch { throw new Error('Invalid workspace skill approval') }
    if (!input||!Array.isArray(input.skills)||input.skills.length===0||input.skills.length>200) throw new Error('Invalid workspace skill approval')
    const scanned=await this.scan(input.sessionId)
    const byRoot=new Map()
    for (const wanted of input.skills) {
      const match=scanned.skills.find(skill=>!skill.allowed&&skill.sha256&&skill.name===wanted?.name&&skill.sha256===wanted?.sha256&&skill.projectRoot)
      // 文件在确认期间被改过或删掉了：不记，界面会重新列出。
      if (!match) continue
      const rows=byRoot.get(match.projectRoot)??[]
      rows.push({name:match.name,sha256:match.sha256})
      byRoot.set(match.projectRoot,rows)
    }
    for (const [root,rows] of byRoot) await this.approvals.allow(root,rows)
    // 两条路都走：直接调用各预设登记的刷新函数，再发事件；有一条通就会刷新。
    if (byRoot.size) { invalidateWorkspaceCatalogs(); this.ctx.emit(WORKSPACE_SKILLS_DECIDED) }
    return this.pending(input.sessionId)
  }
}
for (const method of ['pending','allow']) {
  Remote(method)(WorkspaceSkillsService.prototype[method],{kind:'method',name:method,static:false,private:false,
    addInitializer(initialize) { initializers.push(initialize) },
  })
}
