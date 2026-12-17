/** Message key for a configuration failure; unlisted causes share the general sentence. */
export const issueKey=issue=>({network:'network','missing-cache':'missingCache','picker-unavailable':'pickerUnavailable','invalid-file':'invalidFile',timeout:'timeout',download:'downloadError',storage:'storage',rollback:'rollback',rejected:'rejected','requires-software':'software',expired:'expired',cancelled:'cancelled',
  'invalid-content':'invalidContent','invalid-cache':'damaged','invalid-pending':'damaged','invalid-state':'unusable','unsafe-cache':'unusable'}[issue]??'invalid')
// Several causes share one sentence; the code tells support which one it was.
export const issueText=(t,issue)=>t(issueKey(issue))+'（'+t('code')+issue+'）'
