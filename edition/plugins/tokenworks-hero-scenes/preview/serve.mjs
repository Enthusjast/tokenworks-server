// 预览页的本地静态服务：只监听 127.0.0.1，禁止缓存，改了场景刷新页面就能看到。
// 用法（在插件目录）：node preview/serve.mjs [端口]，然后打开 http://127.0.0.1:8793/preview/
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const port = Number(process.argv[2] ?? 8793)
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' }

createServer(async (request, response) => {
  let path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
  if (path === '/') {
    response.writeHead(302, { location: '/preview/' })
    response.end()
    return
  }
  if (path.endsWith('/')) path += 'index.html'
  const file = normalize(join(root, path))
  if (!file.startsWith(root.endsWith(sep) ? root : root + sep)) {
    response.writeHead(403)
    response.end()
    return
  }
  try {
    const body = await readFile(file)
    response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' })
    response.end(body)
  } catch {
    response.writeHead(404)
    response.end('not found')
  }
}).listen(port, '127.0.0.1', () => console.log(`hero scenes preview: http://127.0.0.1:${port}/preview/`))
