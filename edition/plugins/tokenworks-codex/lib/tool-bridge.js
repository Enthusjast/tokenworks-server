// 本机 MCP 服务：Codex 模型通过它使用词元工坊的工具。
// 这里只转交工具调用，权限确认和实际执行全部由词元工坊的对话循环负责。
// 只监听 127.0.0.1，每个会话独立随机 Bearer 口令，不出现在命令行参数中。
import { createServer } from 'node:http'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

export const SERVER = 'tokenworks'
const MAX_BODY = 8 * 1024 * 1024

/** onCall({ id, name, arguments }) 收到一次工具调用；onBroken() 表示 codex-acp 已不再等待该结果。 */
export async function startToolBridge({ tools, onCall, onBroken }) {
  const secret = randomBytes(32).toString('hex')
  const expected = Buffer.from(`Bearer ${secret}`)
  const waiting = new Map()
  const allowed = header => {
    const given = Buffer.from(String(header ?? ''))
    return given.length === expected.length && timingSafeEqual(given, expected)
  }

  const server = createServer(async (request, response) => {
    const send = (status, body) => {
      if (response.destroyed || response.writableEnded) return
      response.writeHead(status, body ? { 'content-type': 'application/json' } : {}).end(body && JSON.stringify(body))
    }
    if (!allowed(request.headers.authorization)) return send(401)
    if (request.method !== 'POST') return send(405)
    let message
    try {
      const chunks = []
      let size = 0
      for await (const chunk of request) {
        size += chunk.length
        if (size > MAX_BODY) return send(413)
        chunks.push(chunk)
      }
      message = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      return send(400)
    }
    const { id: rpc, method, params } = message ?? {}
    if (rpc === undefined) {
      if (method === 'notifications/cancelled' && [...waiting.values()].some(row => row.rpc === params?.requestId)) {
        onBroken()
      }
      return send(202)
    }
    const reply = result => send(200, { jsonrpc: '2.0', id: rpc, result })
    if (method === 'initialize') {
      return reply({
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: SERVER, version: '1' },
      })
    }
    if (method === 'ping') return reply({})
    if (method === 'tools/list') {
      return reply({
        tools: tools.map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.parameters,
        })),
      })
    }
    if (method !== 'tools/call') {
      return send(200, { jsonrpc: '2.0', id: rpc, error: { code: -32601, message: 'Method not found' } })
    }
    if (!tools.some(tool => tool.name === params?.name)) {
      return reply({ content: [{ type: 'text', text: 'This tool is not available.' }], isError: true })
    }
    const id = `codex_${randomUUID()}`
    waiting.set(id, { rpc, answer: result => { waiting.delete(id); reply(result) } })
    response.once('close', () => { if (waiting.delete(id)) onBroken() })
    onCall({ id, name: params.name, arguments: JSON.stringify(params.arguments ?? {}) })
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  server.unref()

  return {
    config: {
      type: 'http',
      name: SERVER,
      url: `http://127.0.0.1:${server.address().port}/mcp`,
      headers: [{ name: 'Authorization', value: `Bearer ${secret}` }],
    },
    toolNames: tools.map(tool => tool.name),
    answer(id, text, isError) {
      waiting.get(id)?.answer({ content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) })
    },
    close() {
      waiting.clear()
      server.closeAllConnections()
      server.close()
    },
  }
}
