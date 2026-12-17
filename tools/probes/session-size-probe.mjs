// 会话体积探测：只统计大小与事件类型，不输出任何对话内容，可以放心让用户回传结果。
// 用法（用应用自带的 Node 24 即可，不需要另装）：
//   node session-size-probe.mjs <会话文件或目录> [...]
// 目录会递归查找 session*.jsonl.zstd / session*.jsonl。
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, basename } from 'node:path'
import { constants, zstdDecompressSync } from 'node:zlib'

const MB = (n) => (n / 1048576).toFixed(1) + 'MB'

function files(path) {
  if (statSync(path).isFile()) return [path]
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const child = join(path, entry.name)
    if (entry.isDirectory()) return files(child)
    return /^session.*\.jsonl(\.zstd)?$/.test(entry.name) ? [child] : []
  })
}

function decode(bytes, compressed) {
  if (!compressed) return { text: bytes, torn: false }
  try {
    return { text: zstdDecompressSync(bytes), torn: false }
  } catch {
    // 末尾帧写到一半（应用崩溃时常见）：按 DSH 的做法只取已有部分。
    return { text: zstdDecompressSync(bytes, { finishFlush: constants.ZSTD_e_flush }), torn: true }
  }
}

function kindOf(event) {
  const type = event?.type ?? event?.event?.type ?? '?'
  const role = event?.message?.role ?? event?.data?.message?.role ?? event?.role
  return role ? `${type}/${role}` : String(type)
}

for (const path of process.argv.slice(2).flatMap(files)) {
  const bytes = readFileSync(path)
  let result
  try {
    result = decode(bytes, path.endsWith('.zstd'))
  } catch (error) {
    console.log(`\n${path}\n  无法解码：${error.message}`)
    continue
  }
  const lines = result.text.toString('utf8').split('\n').filter(Boolean)
  const sizes = []
  const byKind = new Map()
  const openJobs = new Map()
  const children = new Set()
  let bad = 0
  let last = '?'
  lines.forEach((line, index) => {
    const size = Buffer.byteLength(line)
    let kind = '?'
    try {
      const event = JSON.parse(line)
      kind = index === 0 ? 'header' : kindOf(event)
      // 崩溃时没结束的后台任务、子智能体数量：判断重启后会不会被接着处理。
      if (event.type === 'job/registered') openJobs.set(event.data?.jobId, event.data?.kind ?? '?')
      if (event.type === 'job/settled') openJobs.delete(event.data?.jobId)
      if (event.type === 'subagent/catalog') children.add(event.data?.childId)
      if (index > 0) last = `${kind} ${new Date(event.time).toISOString()}`
    } catch { bad += 1 }
    sizes.push({ index, size, kind })
    const total = byKind.get(kind) ?? { count: 0, bytes: 0 }
    total.count += 1
    total.bytes += size
    byKind.set(kind, total)
  })
  sizes.sort((a, b) => b.size - a.size)
  console.log(`\n${basename(join(path, '..'))}/${basename(path)}`)
  console.log(`  文件 ${MB(bytes.length)}  解压后 ${MB(result.text.length)}（${(result.text.length / bytes.length).toFixed(0)} 倍）  行数 ${lines.length}${result.torn ? '  末尾帧不完整' : ''}${bad ? `  无法解析 ${bad} 行` : ''}`)
  console.log('  按类型：' + [...byKind].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 8)
    .map(([kind, total]) => `${kind} ${total.count} 条 ${MB(total.bytes)}`).join('；'))
  console.log('  最大的 5 行：' + sizes.slice(0, 5).map((row) => `#${row.index} ${row.kind} ${MB(row.size)}`).join('；'))
  console.log(`  子智能体 ${children.size} 个；未结束的后台任务 ${openJobs.size} 个${openJobs.size ? `（${[...openJobs.values()].join('、')}）` : ''}；最后一条 ${last}`)
}
