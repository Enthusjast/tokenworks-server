// Only declared V4 relationships are rewritten. Tool arguments, external child
// identities, message text and independent task/message ids stay unchanged.
function visit(header, events, reference) {
  if (header.parentSession !== undefined) header.parentSession = reference(header.parentSession)
  const message = message => {
    const source = message.source
    switch (source?.kind) {
      case 'agent-message': case 'subagent-settled': source.senderSessionId = reference(source.senderSessionId); break
      case 'session-reference':
        // Released V3 single-capture sources remain valid after V4 migration.
        if ('references' in source) for (const row of source.references) row.sessionId = reference(row.sessionId)
        else source.sessionId = reference(source.sessionId)
        break
      case 'team-message': source.teamId = reference(source.teamId); source.senderId = reference(source.senderId); break
    }
  }
  for (const event of events) {
    const data = event.data
    switch (event.type) {
      case 'subagent/catalog': if (data.mode !== 'external') data.childId = reference(data.childId); break
      case 'tool-workflow/agent-start': data.childId = reference(data.childId); break
      case 'team/member': data.teamId = reference(data.teamId); data.member.id = reference(data.member.id); break
      case 'team/task': data.teamId = reference(data.teamId); if (data.task.ownerId !== undefined) data.task.ownerId = reference(data.task.ownerId); break
      case 'team/message/queued':
        data.teamId = reference(data.teamId); data.message.senderId = reference(data.message.senderId); data.message.targetId = reference(data.message.targetId); break
      case 'team/message/delivered': data.teamId = reference(data.teamId); data.targetId = reference(data.targetId); break
      case 'user/message': message(data); break
      case 'developer/message': case 'system/message': case 'assistant/message': case 'tool/result': message(data.message); break
      case 'agent/inbox/spliced': data.inserted.forEach(message); break
      case 'session/title-llm-request': data.messages.forEach(message); break
    }
  }
}

export function rewriteSessionReferences(header, events, ids) {
  const result = structuredClone({header, events})
  visit(result.header, result.events, id => ids.get(id) ?? id)
  return result
}

export function sessionReferences(header, events) {
  const result = [], copy = structuredClone({header, events})
  visit(copy.header, copy.events, id => { result.push(id); return id })
  return result
}
