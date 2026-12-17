// 只读地提供随包教程目录中的文件：路径限定在 guide/ 内，拒绝隐藏文件与未知类型。
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

// 与 EduWork 桌面外壳约定的地址：外壳探测到它后在「应用」菜单显示「使用教程」。
export const ROUTE = '/eduwork-user-guide'
export const GUIDE_ROOT = fileURLToPath(new URL('../guide/', import.meta.url))

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
}

/** 把请求路径解析为 guide/ 下的文件；无效时返回 null。 */
export function resolveGuidePath(pathname, root = GUIDE_ROOT) {
  if (typeof pathname !== 'string' || !pathname.startsWith(ROUTE)) return null
  let rest
  try { rest = decodeURIComponent(pathname.slice(ROUTE.length)) } catch { return null }
  if (rest === '' || rest === '/') rest = '/index.html'
  if (!rest.startsWith('/') || rest.includes('\0') || rest.includes('\\')) return null
  const relative = normalize(rest).replace(/^[/\\]+/, '')
  if (relative.split(/[/\\]/).some(part => part === '..' || part.startsWith('.'))) return null
  if (!TYPES[extname(relative).toLowerCase()]) return null
  const file = join(root, relative)
  return file.startsWith(root.endsWith(sep) ? root : root + sep) ? file : null
}

/** 在 <html> 上写入 data-theme；无效主题时原样返回。 */
export function withTheme(body, theme) {
  if (theme !== 'light' && theme !== 'dark') return body
  return Buffer.from(String(body).replace(/<html\b/i, `<html data-theme="${theme}"`))
}

/** HTTP 处理器：GET/HEAD 返回文件，其他一律 404/405。 */
export function createGuideHandler({ root = GUIDE_ROOT, read = readFile } = {}) {
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://local')
    const pathname = url.pathname
    if (pathname === ROUTE) {
      res.writeHead(301, { Location: ROUTE + '/' }); res.end(); return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }); res.end(); return
    }
    const file = resolveGuidePath(pathname, root)
    let body = null
    if (file) body = await read(file).catch(() => null)
    if (!body) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found'); return }
    // ?theme=light|dark：跟随应用的深浅色设置，而不是系统设置（页面不运行脚本，由这里写入 data-theme）。
    if (extname(file).toLowerCase() === '.html') body = withTheme(body, url.searchParams.get('theme'))
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file).toLowerCase()],
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'self'",
    })
    res.end(req.method === 'HEAD' ? undefined : body)
  }
}
