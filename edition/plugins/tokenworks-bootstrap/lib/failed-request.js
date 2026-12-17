// 失败排查要的是出问题的那次请求：API 无状态，一次请求已带全部上下文（系统提示词、注入的 AGENTS.md 和记忆、
// 对话、工具定义）。这里在模型适配器外记住每个会话最近一次失败的请求，成功一次就清掉；
// tokenworks-failure-report 经 bootstrap 的 failedRequest() 取用。只在内存里，重启后没有，界面退回按会话日志整理。

const MAX_SESSIONS = 20

// 运行时在调用适配器之前已把文件（以及模型收不了的图片）换成一段说明文字，里面有文件名、内容哈希和本机保存路径
//（dsh-llm 的 fileHandleText、requestImageHandleText、offloadedImageText、textOnlyImageText）。这里按那几种固定格式抹掉。
const QUOTED = String.raw`"(?:[^"\\]|\\.)*"`
const HANDLE_SCRUBS = [
  [new RegExp(String.raw`\[File ${QUOTED} \((\d+) bytes, sha256:[0-9a-f]*\)`, 'g'), '[File ($1 bytes)'],
  [new RegExp(String.raw`(verbatim read-only copy saved at )${QUOTED}`, 'g'), '$1"…"'],
  [new RegExp(String.raw`(Image |image omitted to fit request image limits; )(?:${QUOTED} \(sha256:[0-9a-f]+\)|sha256:[0-9a-f]+)`, 'g'), '$1(attachment)'],
  [new RegExp(String.raw`(Normalized copy \(read-only; may be resized or re-encoded\): )${QUOTED}`, 'g'), '$1"…"'],
  [/(image omitted because this model accepts text only; attachment) sha256:[0-9a-f]+/g, '$1'],
]
const HANDLE_HINT = /\[File "|verbatim read-only copy|Normalized copy \(read-only|sha256:/

/** 抹掉附件说明文字里的文件名、内容哈希和本机路径；其余文字原样。 */
export function scrubAttachmentText(text) {
  if (!HANDLE_HINT.test(text)) return text
  let out = text
  for (const [pattern, replacement] of HANDLE_SCRUBS) out = out.replace(pattern, replacement)
  return out
}

/** 图片、文件只留类型、大小、尺寸，不带附件编号和文件名；文字里的附件说明同样抹掉名字和路径。 */
function attachmentReplacer(key, value) {
  if (typeof value === 'string') return scrubAttachmentText(value)
  if (value && typeof value === 'object' && value.attachment && typeof value.attachment === 'object') {
    const { mediaType, bytes, width, height } = value.attachment
    if (value.type === 'image') return { type: 'image', mediaType, bytes, width, height, ...(value.offloaded ? { offloaded: true } : {}) }
    if (value.type === 'file') return { type: 'file', mediaType, bytes }
  }
  return value
}

/** 请求转成可上传的普通对象：模型、协议、推理强度、系统提示词、消息、工具定义（完整 JSON Schema）。 */
export function requestBody(options, meta) {
  const api = typeof meta?.api === 'string' && meta.api ? meta.api : undefined
  const picked = {
    provider: options?.provider, model: options?.model, ...(api ? { api } : {}),
    reasoningEffort: options?.reasoningEffort,
    system: options?.system, tools: options?.tools ?? [],
    temperature: options?.temperature, maxTokens: options?.maxTokens,
  }
  // 附件只出现在消息里：系统提示词和工具定义不动。
  return { ...JSON.parse(JSON.stringify(picked)), messages: JSON.parse(JSON.stringify(options?.messages ?? [], attachmentReplacer)) }
}

export function createFailedRequestStore({ now = Date.now } = {}) {
  const entries = new Map()
  return {
    failed(options, failure, meta) {
      const session = options?.sessionId
      // 起标题、压缩这类旁路请求（带 purpose）共用会话编号：不记，也不让它清掉主请求。
      if (typeof session !== 'string' || !session || options.purpose !== undefined) return
      entries.delete(session)
      entries.set(session, { options, meta, code: String(failure?.code ?? 'UNKNOWN'), at: now() })
      if (entries.size > MAX_SESSIONS) entries.delete(entries.keys().next().value)
    },
    succeeded(options) {
      if (typeof options?.sessionId === 'string' && options.purpose === undefined) entries.delete(options.sessionId)
    },
    /** 退出登录、换账号时清空：上一个人的请求不留给下一个人提交。 */
    clear() { entries.clear() },
    /** 这个会话最近一次失败的请求（已转成普通对象）和记下的时间 at；没有返回 null。 */
    get(sessionId) {
      const entry = entries.get(sessionId)
      return entry ? { code: entry.code, at: entry.at, request: requestBody(entry.options, entry.meta) } : null
    },
  }
}

/** 包装模型适配器：请求以错误结束（finish 或抛出）时记下，正常结束时清掉；用户取消不算。 */
export function withRequestCapture(adapter, store, { resolveApi } = {}) {
  const metaFor = options => {
    if (typeof resolveApi !== 'function') return undefined
    try {
      const api = resolveApi(options?.provider, options?.model)
      return typeof api === 'string' && api ? { api } : undefined
    } catch { return undefined }
  }
  async function* guard(chunks, options) {
    try {
      for await (const chunk of chunks) {
        if (chunk?.type === 'finish') {
          if (chunk.reason?.kind === 'error') store.failed(options, chunk.reason.failure, metaFor(options))
          else store.succeeded(options)
        }
        yield chunk
      }
    } catch (error) {
      if (error?.name !== 'AbortError') store.failed(options, error, metaFor(options))
      throw error
    }
  }
  const wrapped = Object.create(adapter)
  wrapped.stream = options => guard(adapter.stream(options), options)
  if (typeof adapter.prepareCall === 'function') {
    wrapped.prepareCall = async (...args) => {
      const prepared = await adapter.prepareCall(...args)
      return { ...prepared, stream: options => guard(prepared.stream(options), options) }
    }
  }
  return wrapped
}
