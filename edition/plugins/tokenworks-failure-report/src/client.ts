// 失败那一轮末尾的「提交给学校排查」：点开先预览要上传的内容和大小，确认后才提交。
// 优先提交出问题的那次请求（完整上下文），不在内存里时退回按会话记录整理的这一轮。
// 挂在 conversation.chat.turnTail（每轮末尾，失败的一轮也会渲染）；用户取消、额度用完、
// 登录失效、上下文超长这几类不是平台问题，不显示；这一轮用的是用户自己配置的服务商时也不显示（宿主按路由判断）。
// 控件用 DSH 的共享组件。

import { createElement as h, useEffect, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import remoteClient from '../lib/typert.remote-client.js'
import { reportableFailure } from '../lib/turn-record.js'

export const inject = ['slots', 'remote']
export const wire = remoteClient

const zh = () => String(document.documentElement.lang || navigator.language || 'zh').toLowerCase().startsWith('zh')
const copy = () => zh() ? {
  action: '提交给学校排查',
  title: '提交给学校排查',
  intro: '模型服务由大模型公共服务平台（网络信息中心）运维。提交后，平台运维能看到以下内容，用来定位问题：',
  request: {
    items: [
      '出问题的那一次模型请求的完整内容：系统提示词，自动注入的上下文（AGENTS.md、技能说明、记忆等），这个会话到这一步的全部对话和工具调用，以及工具定义',
      '附加的图片和文件只报类型、大小和尺寸；工具读取过的文件内容和文件路径（可能含电脑用户名）会随对话原样包含',
      '错误信息、模型名称、推理强度、请求编号、词元工坊版本和时间',
    ],
    privacy: '不会另外附上你的学工号和 IP；对话、记忆或工具输出里本来就有的个人信息会原样包含，请先点「查看将提交的内容」核对。记录只给模型平台运维看，30 天后自动删除。内容很长时，较早的消息会被截短。',
    size: (kb: string, count: number) => `本次约 ${kb} KB，含 ${count} 条消息。`,
  },
  turn: {
    items: [
      '你在这一轮发的消息和模型的回复（长文本截到约 8000 字）',
      '工具调用的名称和参数，工具输出只保留前约 2000 字',
      '错误信息、模型名称、请求编号、词元工坊版本和时间',
    ],
    privacy: '出问题的请求已不在内存中（例如重启过），这次按会话记录整理。系统提示词、自动注入的上下文和模型的思考过程只报字数，不含原文。不包含你的学工号和 IP。记录只给模型平台运维看，30 天后自动删除。只提交这一轮，不会提交整个会话。',
    size: (kb: string, count: number) => `本次约 ${kb} KB，共 ${count} 条记录。`,
  },
  truncated: '内容较长，已截断一部分。',
  show: '查看将提交的内容', hide: '收起内容',
  cancel: '取消', submit: '提交', submitting: '提交中…', loading: '正在准备…', close: '关闭',
  done: (id: string) => `已提交，编号 ${id}。向运维反馈时请附上编号。`,
} : {
  action: 'Send to USTC for triage',
  title: 'Send to USTC for triage',
  intro: 'The model service is run by the USTC public LLM platform (Network Information Center). Platform operators will see the following:',
  request: {
    items: [
      'The full model request that failed: the system prompt, automatically injected context (AGENTS.md, skill instructions, memory and so on), the whole conversation and tool calls up to this point, and the tool definitions',
      'Attached images and files as type, size and dimensions only; file content and file paths that tools read (paths may contain your computer user name) are included as they appear in the conversation',
      'The error, model name, reasoning effort, request IDs, TokenWorks version and time',
    ],
    privacy: 'Your staff or student ID and IP are not added; personal information already present in the conversation, memory or tool output is included as is, so check it under "Show what will be sent" first. Only platform operators can read it; it is deleted after 30 days. Earlier messages are shortened when the request is very long.',
    size: (kb: string, count: number) => `About ${kb} KB, ${count} messages.`,
  },
  turn: {
    items: [
      'Your message and the model reply in this turn (long text cut at about 8,000 characters)',
      'Tool call names and arguments; tool output keeps only the first 2,000 characters or so',
      'The error, model name, request IDs, TokenWorks version and time',
    ],
    privacy: 'The failed request is no longer in memory (for example after a restart), so this is built from the conversation record. The system prompt, automatically injected context and the model\'s reasoning are sent as lengths only, not their text. Your staff or student ID and IP are not included. Only platform operators can read it; it is deleted after 30 days. Only this turn is sent, not the whole conversation.',
    size: (kb: string, count: number) => `About ${kb} KB, ${count} records.`,
  },
  truncated: 'Some long content was cut.',
  show: 'Show what will be sent', hide: 'Hide content',
  cancel: 'Cancel', submit: 'Send', submitting: 'Sending…', loading: 'Preparing…', close: 'Close',
  done: (id: string) => `Sent. Reference ${id} — include it when you contact support.`,
}

const failedText = () => zh() ? '暂时无法提交，请稍后重试。' : 'Could not submit right now. Please try again later.'
const unwrap = (result: any) => {
  if (result?.ok === true) return result.value
  throw new Error(failedText())
}

const textStyle = { fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' }

export function FailureTail(props: any) {
  const failure = reportableFailure(props?.turn?.end?.data?.reason)
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState<any>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [submittedId, setSubmittedId] = useState<string | null>(null)
  const [showContent, setShowContent] = useState(false)
  // 宿主确认这一轮走的是学校模型平台之前不显示按钮；问不到（旧宿主）时照旧显示，点开后由预览说明。
  const [reportable, setReportable] = useState<boolean | null>(null)
  const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : null
  const turnNumber = props?.turn?.turn
  const remote = props?.failure?.current
  useEffect(() => {
    if (failure === null || sessionId === null || remote == null) return
    let live = true
    setReportable(null)
    Promise.resolve(remote.reportable?.(JSON.stringify({ sessionId, turn: turnNumber })))
      .then((result: any) => { if (live) setReportable(result?.ok === true ? result.value?.reportable !== false : true) },
        () => { if (live) setReportable(true) })
    return () => { live = false }
  }, [failure === null, sessionId, turnNumber, remote])
  if (failure === null || sessionId === null || remote == null || reportable !== true) return null
  const t = copy()
  const request = (token?: string) => JSON.stringify({ sessionId: props.sessionId, turn: props.turn.turn, language: zh() ? 'zh' : 'en', ...(token ? { token } : {}) })

  const ask = async () => {
    setOpen(true); setPreview(null); setMessage(null); setShowContent(false)
    try {
      const value = unwrap(await props.failure.current.preview(request()))
      if (value.submittedId) setSubmittedId(value.submittedId)
      setPreview(value)
      if (!value.ready) setMessage(value.message)
    } catch { setMessage(failedText()) }
  }
  const send = async () => {
    setBusy(true)
    try {
      // 带上预览给的一次性凭据：Host 只提交与预览内容一致的这一轮。
      const value = unwrap(await props.failure.current.submit(request(preview?.token ?? undefined)))
      if (value.ok && value.id) { setSubmittedId(value.id); setOpen(false) } else setMessage(value.message)
    } catch { setMessage(failedText()) }
    finally { setBusy(false) }
  }

  // 提交的是出问题的那次请求，还是退回按会话记录整理的这一轮：说明文字跟着变。
  const scope = preview?.kind === 'turn' ? t.turn : t.request
  const body = preview === null && message === null
    ? h('p', { style: textStyle }, t.loading)
    : h('div', { style: { display: 'grid', gap: 8 } },
      h('p', { style: { ...textStyle, margin: 0 } }, t.intro),
      h('ul', { style: { ...textStyle, margin: 0, paddingLeft: 18 } }, ...scope.items.map(item => h('li', { key: item }, item))),
      h('p', { style: { ...textStyle, margin: 0 } }, scope.privacy),
      preview?.ready ? h('p', { style: { ...textStyle, margin: 0 } },
        scope.size((preview.bytes / 1024).toFixed(1), preview.eventCount), preview.truncated ? ` ${t.truncated}` : '') : null,
      // 默认收起；展开后显示的就是提交的原文，用户可以逐条核对。
      preview?.ready && preview.content ? h('div', null,
        h(Button, { variant: 'ghost', size: 'sm', 'aria-expanded': showContent, onClick: () => setShowContent(value => !value) }, showContent ? t.hide : t.show),
        showContent ? h('pre', { tabIndex: 0, style: { margin: '8px 0 0', maxHeight: 240, overflow: 'auto', padding: '8px 10px', borderRadius: 8,
          background: 'var(--dsw-alias-bg-layer-1)', border: '.5px solid var(--dsw-alias-border-l2)', color: 'var(--dsw-alias-label-secondary)',
          fontFamily: 'var(--dsw-font-markdown-code-font-family)', fontSize: 12, lineHeight: '18px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, preview.content) : null) : null,
      message ? h('p', { role: 'alert', style: { ...textStyle, margin: 0, color: 'var(--dsw-alias-state-error-primary)' } }, message) : null)

  return h('div', { style: { padding: '2px 0 2px 18px' } },
    submittedId
      ? h('span', { role: 'status', style: textStyle }, t.done(submittedId))
      : h(Button, { variant: 'ghost', size: 'sm', onClick: ask }, t.action),
    h(Modal, {
      open, title: t.title, closeLabel: t.close, onClose: () => { if (!busy) setOpen(false) },
      footer: h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
        h(Button, { variant: 'outline', size: 'sm', onClick: () => setOpen(false), disabled: busy }, t.cancel),
        h(Button, { variant: 'primary', size: 'sm', onClick: send, disabled: busy || !preview?.ready || Boolean(submittedId) }, busy ? t.submitting : t.submit)),
    }, body))
}

export async function apply(ctx: any): Promise<void> {
  const disposeRemote = await ctx.remote.$mount(remoteClient)
  ctx.effect(() => disposeRemote, 'tokenworks-failure-report: remote descriptors')
  ctx.inject(['remote.tokenworksFailure'], (scope: any) => {
    const failure = { current: scope.remote.tokenworksFailure }
    scope.slots.inject('conversation.chat.turnTail', () => scope.slots.register({
      name: 'conversation.chat.turnTail',
      id: '@ustc/tokenworks-failure-report',
      order: 90,
      inject: () => ({ failure }),
    }, FailureTail))
    return () => { failure.current = null }
  })
}
