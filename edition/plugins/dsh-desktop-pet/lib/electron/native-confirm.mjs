// 系统原生确认框（GATEWAY-SESSION-SECRET.md 选项 c）。
//
// 本机网关的 owner 身份可能被同一用户的进程冒充（例如智能体命令伪造 cookie），所以手机远程里会扩大权限的动作
// 在执行前由 Host 插件经私有 bridge 请主进程弹框，用户在系统对话框里点了才算数。bridge 的令牌只经管道交给 Host，
// 网页界面和智能体都拿不到。提示文字由这里按固定种类生成，调用方只能填数据（设备名、工作区名等），
// 不能自拟标题和按钮，避免用误导的文字骗用户点确认。

const MAX={name:64,platform:32,code:32,title:200,path:4096}
const CHANNELS=new Set(['app','wechat'])

/**
 * 去掉控制字符（Cc）、看不见的格式字符（Cf：零宽字符、方向标记和覆盖符、BOM、软连字符等）、行分隔符和段分隔符
 * （Zl、Zp，即 U+2028、U+2029）以及 U+180E，一律换成空格：设备名来自手机，不能让它改动对话框里文字的显示顺序，
 * 也不能在对话框里拼出假的一行（审计 S-5）。零宽连接符 U+200D 保留：组合表情要用它，它不改方向也不换行。
 */
function clean(value){
  return value.replace(/(?!\u200d)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u180e]/gu,' ').trim()
}

function text(body,key,limit){
  const value=body[key]
  if(typeof value!=='string'||value.length===0||value.length>limit)throw Error('Invalid confirmation field '+key)
  const cleaned=clean(value)
  if(!cleaned)throw Error('Invalid confirmation field '+key)
  return cleaned
}

function exactKeys(body,keys){
  const actual=Object.keys(body).sort(),expected=[...keys].sort()
  if(actual.length!==expected.length||actual.some((key,index)=>key!==expected[index]))throw Error('Unexpected confirmation fields')
}

/** 校验 bridge 收到的确认请求，只认下面几种。 */
export function validateConfirmRequest(body){
  if(body===null||typeof body!=='object'||Array.isArray(body))throw Error('Confirmation request required')
  switch(body.kind){
    case 'mail-send': {
      exactKeys(body,['kind','from','fromName','to','cc','bcc','subject','body','attachments','reply'])
      // 不裁剪、不清洗后继续发送。会改变字段显示顺序、仿造下一行的输入直接拒绝。
      const plain=value=>typeof value==='string'&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
      const list=(items,max)=>Array.isArray(items)&&items.length<=max&&items.every(item=>plain(item)&&item.trim())
      if(!plain(body.from)||!body.from||!plain(body.fromName)||!plain(body.subject)||!body.subject||
        !list(body.to,50)||!body.to.length||!list(body.cc,50)||!list(body.bcc,50)||!list(body.attachments,10)||
        typeof body.reply!=='boolean'||typeof body.body!=='string'||!body.body.trim()||
        !plain(body.body.replace(/\r?\n|\t/g,''))||Buffer.byteLength(JSON.stringify(body))>8192)throw Error('Invalid mail confirmation')
      return body
    }
    case 'trust-device':
      exactKeys(body,['kind','name','platform','code'])
      if(typeof body.code!=='string'||!/^[0-9 ]{1,32}$/u.test(body.code))throw Error('Invalid confirmation code')
      return {kind:'trust-device',name:text(body,'name',MAX.name),platform:text(body,'platform',MAX.platform),code:body.code.trim()}
    case 'open-workspace':
      exactKeys(body,['kind','title','path'])
      return {kind:'open-workspace',title:text(body,'title',MAX.title),path:text(body,'path',MAX.path)}
    case 'set-channel':
      exactKeys(body,['kind','channel'])
      if(!CHANNELS.has(body.channel))throw Error('Invalid channel')
      return {kind:'set-channel',channel:body.channel}
    case 'reset-identity':
    case 'clear-enroll-block':
      exactKeys(body,['kind'])
      return {kind:body.kind}
    default:
      throw Error('Unknown confirmation kind')
  }
}

/** 按种类生成对话框文字。按钮固定为「取消」在前、默认、按 Esc 也是取消。 */
export function confirmationDialog(request,zh){
  const cancel=zh?'取消':'Cancel'
  switch(request.kind){
    case 'mail-send': {
      const row=(cn,en,value)=>(zh?cn:en)+' · '+value
      const fields=[
        row('发件人','From',request.from),row('发件人名称','Sender name',request.fromName||'—'),
        row('收件人','To',request.to.join(', ')),row('抄送','Cc',request.cc.join(', ')||'—'),
        row('密送','Bcc',request.bcc.join(', ')||'—'),row('主题','Subject',request.subject),
        row('附件','Attachments',request.attachments.length?JSON.stringify(request.attachments):'—'),
        row('正文','Body',request.body),
      ]
      return {title:zh?'邮件助手':'Mail assistant',
        message:request.reply?(zh?'确认发送这封回复？':'Send this reply?'):(zh?'确认发送这封邮件？':'Send this email?'),
        detail:fields.join('\n'),buttons:[cancel,zh?'发送':'Send']}
    }
    case 'trust-device':return {title:zh?'信任这台手机':'Trust this phone',
      message:zh?`信任「${request.name}」（${request.platform}）远程控制这台电脑？`:`Let “${request.name}” (${request.platform}) control this computer remotely?`,
      detail:zh?`核对码：${request.code}\n\n只有手机上显示的核对码与这里一致、并且这是你本人的手机时才点「信任」。信任后，这台手机可以查看会话、发起任务和处理审批。如果你没有在手机上发起接入，请点「取消」。`
        :`Verification code: ${request.code}\n\nTrust it only if the phone shows the same code and it is your own phone. A trusted phone can read sessions, start tasks and answer approvals. If you did not start pairing on a phone, choose Cancel.`,
      buttons:[cancel,zh?'信任':'Trust']}
    case 'open-workspace':return {title:zh?'对手机放开工作区':'Open a workspace to phones',
      message:zh?`对手机放开工作区「${request.title}」？`:`Open the workspace “${request.title}” to phones?`,
      detail:zh?`${request.path}\n\n放开后，手机在这个工作区里发起的任务不再必须经过审批。`:`${request.path}\n\nTasks started from a phone in this workspace will no longer always require approval.`,
      buttons:[cancel,zh?'放开':'Open']}
    case 'set-channel':return request.channel==='app'
      ?{title:zh?'允许手机远程':'Allow phone remote control',message:zh?'允许已信任的手机远程控制这台电脑？':'Allow trusted phones to control this computer remotely?',
        detail:zh?'打开后，已信任的手机可以经学校中继查看会话、发起任务和处理审批。':'Trusted phones will be able to read sessions, start tasks and answer approvals through the school relay.',
        buttons:[cancel,zh?'允许':'Allow']}
      :{title:zh?'改用微信控制':'Use WeChat control',message:zh?'改用微信远程控制这台电脑？':'Control this computer from WeChat?',
        detail:zh?'打开后，绑定的微信可以向这台电脑发消息、发起任务。':'The linked WeChat account will be able to send messages and start tasks on this computer.',
        buttons:[cancel,zh?'改用微信':'Use WeChat']}
    case 'reset-identity':return {title:zh?'重置远程身份':'Reset remote identity',message:zh?'重置这台电脑的远程身份？':'Reset this computer’s remote identity?',
      detail:zh?'已信任的手机都要重新信任，中继上的旧电脑会被移除，不能撤销。':'Every trusted phone must be trusted again and the old computer is removed from the relay. This cannot be undone.',
      buttons:[cancel,zh?'重置':'Reset']}
    case 'clear-enroll-block':return {title:zh?'解除接入暂停':'Resume pairing',message:zh?'解除手机接入的暂停？':'Resume phone pairing now?',
      detail:zh?'有手机多次请求接入被拒绝或超时，接入已暂停 1 小时。解除后手机可以立即再次请求接入。':'Pairing was paused for an hour after repeated declined or expired requests. Phones can request pairing again right away.',
      buttons:[cancel,zh?'解除':'Resume']}
    default:throw Error('Unknown confirmation kind')
  }
}

/** 一次只弹一个；有框开着时新的请求直接按取消处理。没有主窗口时弹应用级对话框。 */
export function nativeConfirm({dialog,getWindow,locale,focus}){
  let pending=false,closed=false
  return {
    async confirm(request){
      if(closed||pending)return {confirmed:false}
      pending=true
      try{
        const window=getWindow()
        focus()
        const {buttons,...content}=confirmationDialog(request,locale().startsWith('zh'))
        const options={type:'warning',buttons,defaultId:0,cancelId:0,noLink:true,...content}
        const usable=window&&!window.isDestroyed()
        const {response}=await (usable?dialog.showMessageBox(window,options):dialog.showMessageBox(options))
        return {confirmed:!closed&&response===1}
      }finally{pending=false}
    },
    close(){closed=true},
  }
}
