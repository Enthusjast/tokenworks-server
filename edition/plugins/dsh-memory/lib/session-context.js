import { hasExternalSources, INTERNAL_MEMORY_TOOLS, normalizeSources } from './core.js'

// V4 rejects the retired plugin wrapper. Use the same producer name that the
// official V3 migration assigns to our historical Memory notices.
export function memoryMessageSource(session, summary) {
  const producer = session?.header?.version >= 4
    ? { kind: 'plugin:memory-native' }
    : { kind: 'plugin', plugin: 'memory-native' }
  return { ...producer, form: 'notice', summary }
}

function sessionEvents(session) {
  if (session == null) return []
  const events = typeof session.snapshotEvents === 'function'
    ? session.snapshotEvents()
    : session.events
  if (!Array.isArray(events)) throw new Error('local Memory requires a readable Session event snapshot')
  return events
}

function latestDirectUserEvent(events) {
  return events.findLast(event => event.type === 'user/message' && event.data?.source?.kind === 'user')
}

export function explicitMemoryRequest(session) {
  const message = latestDirectUserEvent(sessionEvents(session))?.data
  const text = (Array.isArray(message?.content)
    ? message.content.filter(block => block?.type === 'text').map(block => block.text).join('\n')
    : '').toLowerCase()
  if (/(?:不要|别|不用|无需|千万别)(?:记住|记下来|保存|存.{0,4}(?:memory|记忆))|\b(?:do not|don't|never|not)\s+(?:remember|save|store)\b/iu.test(text)) {
    return false
  }
  return /(?:请?记住|记一下|记下来|请记得|保存.{0,8}(?:memory|记忆)|存.{0,8}(?:memory|记忆)|\bplease\s+remember\b|\bremember\s+(?:this|that|my|i\b|to\s+always|for\s+future)|\bsave\s+(?:this|that|it)\s+(?:to|in|as)\s+memory\b)/iu.test(text)
}

function observedSources(exec) {
  const session = exec?.agent?.session
  const events = sessionEvents(session)
  const direct = latestDirectUserEvent(events)
  const sources = []
  if (session != null) {
    sources.push({
      kind: 'session', sessionId: String(session.id),
      messageId: direct?.data?.id === undefined ? null : String(direct.data.id),
      eventSeq: Number.isSafeInteger(direct?.seq) ? direct.seq : null,
      label: 'direct user message',
    })
    const after = Number.isSafeInteger(direct?.seq) ? direct.seq : -1
    for (const event of events) {
      if (event.seq <= after || event.type !== 'tool/call') continue
      const toolName = typeof event.data?.name === 'string' ? event.data.name : ''
      if (toolName === '' || INTERNAL_MEMORY_TOOLS.has(toolName)) continue
      sources.push({
        kind: 'tool', sessionId: String(session.id), eventSeq: event.seq, toolName,
        callId: event.data?.callId === undefined ? null : String(event.data.callId),
      })
    }
  }
  return sources
}

// Tools that bring outside content into the conversation: the browser, web search and fetch, reading mail and
// literature. Mirrors readsExternalContent in dsh-tool-browser/lib/outbound-guard.js.
function readsExternalContent(name) {
  return name === 'browser' || name === 'web_search' || name === 'web_fetch'
    || (typeof name === 'string' && (/^mail_(?!send$)/.test(name) || name.startsWith('literature_')))
}

/**
 * Whether anything in the whole session so far came from outside (audit 2026-11-24 A5): a page, mail or paper read
 * in an earlier turn can still steer a later one, and so can a file or image the user attached. Unlike the per-turn
 * rule below, this does not reset when the user sends a new message.
 */
export function sessionReadExternalContent(session) {
  for (const event of sessionEvents(session)) {
    if (event.type === 'tool/call' && readsExternalContent(event.data?.name)) return true
    if (event.type === 'user/message' && Array.isArray(event.data?.content)
      && event.data.content.some(block => block != null && typeof block === 'object' && block.type !== 'text')) return true
  }
  return false
}

export function hasObservedExternalContext(exec, supplied = []) {
  const observed = observedSources(exec)
  // Any tool in the current turn (its output may be anything), or outside content anywhere earlier in the session.
  if (observed.some(source => source.kind === 'tool')) return true
  if (sessionReadExternalContent(exec?.agent?.session)) return true
  return hasExternalSources(supplied)
}

export function executionSources(exec, supplied = []) {
  // Server-observed provenance precedes model-supplied citations so supplied entries
  // can never crowd out observed session/tool evidence at MAX_SOURCES truncation.
  return normalizeSources([...observedSources(exec), ...(Array.isArray(supplied) ? supplied : [])])
}
