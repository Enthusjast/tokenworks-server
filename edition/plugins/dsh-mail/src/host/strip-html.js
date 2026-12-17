export function stripHtmlBlocks(html) {
  const open = /<(script|style|head|title)/gi, closes = new Map()
  let output = '', last = 0, match
  while ((match = open.exec(html)) !== null) {
    const tag = match[1].toLowerCase()
    let close = closes.get(tag)
    // A cached miss stays a miss for every later opening tag; a cached hit
    // before this tag was consumed by an earlier block.
    if (close === undefined || (close !== null && close.index < match.index)) {
      const search = new RegExp(`<\\/${tag}\\s*>`, 'gi')
      search.lastIndex = open.lastIndex
      close = search.exec(html)
      closes.set(tag, close)
    }
    if (close === null) continue
    output += html.slice(last, match.index) + ' '
    last = close.index + close[0].length
    open.lastIndex = last
  }
  return output + html.slice(last)
}

export function stripHtmlTags(html) {
  let output = '', last = 0, start = html.indexOf('<')
  while (start !== -1) {
    const end = html.indexOf('>', start + 1)
    if (end === -1) break
    // [^>]+ needs at least one character, and a later '<' cannot reach past this '>'.
    if (end === start + 1) { start = html.indexOf('<', start + 1); continue }
    output += html.slice(last, start) + ' '
    last = end + 1
    start = html.indexOf('<', last)
  }
  return output + html.slice(last)
}
