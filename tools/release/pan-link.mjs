#!/usr/bin/env node
// 为科大云盘（pan.ustc.edu.cn）上已上传的文件取公开下载直链，供 ci/release-desktop.sh 使用。
// 用网盘 OAuth 的「分享」接口：每个文件建一个公开分享链接（已有则复用），取其下载地址
// https://pan.ustc.edu.cn/seafile/seafhttp/f/<token>/（直接出文件，支持断点续传，不过期）。
//
//   node tools/release/pan-link.mjs login                    首次或 refresh_token 过期时：浏览器授权一次
//   node tools/release/pan-link.mjs link <版本> <文件名>...   每行输出「文件名=直链」
//
// 文件由 rclone 传到 ustcpan:TokenWorks/<版本>/<文件名>，即资料库 PAN_REPO_ID 中的 /<版本>/<文件名>。
// 链接按路径指向文件：已发布的文件不要删除或覆盖。路径下的文件一换，跳转表、固定下载入口和发布页发出去的就跟着换了，
// 链接本身不变。ci/upload-release.ps1 因此只传云盘上还没有的文件（同名同内容跳过，内容不同就停下交给负责人，
// 不用 --ignore-times 之类强行覆盖）；发版后是否被改过，用 tools/release/verify-published-downloads.mjs 定期核对。
// 凭据都在钥匙串（账户 tokenworks），不进仓库、不打印：
//   pan.ustc.edu.cn-oauth-client   OAuth client_id
//   pan.ustc.edu.cn-oauth-secret   OAuth client_secret
//   pan.ustc.edu.cn-oauth-refresh  refresh_token（每次刷新后轮换，由本工具写回）
// 网盘 OAuth 客户端需登记回调 http://127.0.0.1:8765/callback，授权范围 file.share。
import {execFileSync, spawnSync} from 'node:child_process'
import {createHash, randomBytes} from 'node:crypto'
import {createServer} from 'node:http'

const pan = process.env.PAN_URL ?? 'https://pan.ustc.edu.cn/api'
const repoId = process.env.PAN_REPO_ID ?? '3a4993e7-7f19-4f2d-a458-77e779c608b8'
const redirectUri = 'http://127.0.0.1:8765/callback'

const keychain = {
  get(service) {
    try { return execFileSync('security', ['find-generic-password', '-a', 'tokenworks', '-s', service, '-w'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim() }
    catch { return '' }
  },
  set(service, value) {
    if (!/^[A-Za-z0-9._-]+$/.test(service) || /[\r\n\0]/.test(value)) throw Error('钥匙串参数格式无效')
    const hex = Buffer.from(value, 'utf8').toString('hex')
    const line = `add-generic-password -U -a tokenworks -s ${service} -X ${hex}\n`
    if (Buffer.byteLength(line) >= 4096) throw Error('钥匙串凭据过长，无法写入')
    // 通过 security -i 的标准输入并以 -X 十六进制写入，避免 refresh_token 出现在进程命令行参数（ps）中。
    const result = spawnSync('security', ['-i'], {input: line, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']})
    if (result.error) throw result.error
    if (result.status !== 0 || (result.stderr && result.stderr.trim())) {
      throw Error(`写入钥匙串失败：${(result.stderr || '').trim() || `exit ${result.status}`}`)
    }
    if (keychain.get(service) !== value) throw Error(`写入钥匙串后校验失败：${service}`)
  },
}
function client() {
  const id = keychain.get('pan.ustc.edu.cn-oauth-client'), secret = keychain.get('pan.ustc.edu.cn-oauth-secret')
  if (!id || !secret) throw Error('钥匙串里缺少网盘 OAuth 客户端（pan.ustc.edu.cn-oauth-client / -secret）')
  return {id, secret}
}

async function token(params) {
  const {id, secret} = client()
  const response = await fetch(`${pan}/oauth/token`, {method: 'POST', body: new URLSearchParams({...params, client_id: id, client_secret: secret})})
  const body = await response.json().catch(() => ({}))
  const data = body.data ?? body
  if (!data.access_token) throw Error(`网盘授权失败：${body.error_description ?? body.message ?? response.status}`)
  if (data.refresh_token) keychain.set('pan.ustc.edu.cn-oauth-refresh', data.refresh_token)
  return data.access_token
}

async function accessToken() {
  const refresh = keychain.get('pan.ustc.edu.cn-oauth-refresh')
  if (!refresh) throw Error('尚未授权：先运行 node tools/release/pan-link.mjs login')
  return token({grant_type: 'refresh_token', refresh_token: refresh})
}

// 网盘 API 的来源签名：参数按键排序，用原始值（不做 URL 编码）拼成 key=value&… 后取 MD5（不带 src 时无密钥）。
// POST 的请求体字段也参与签名，值为 null 的除外；这些字段不放进查询串，查询串只有 timestamp 和 sn。
function signed(params, body = {}) {
  const all = {...params, timestamp: String(Math.floor(Date.now() / 1000))}
  const fields = {...all, ...Object.fromEntries(Object.entries(body).filter(([, value]) => value !== null))}
  const text = Object.keys(fields).sort().map(key => `${key}=${fields[key]}`).join('&')
  return new URLSearchParams({...all, sn: createHash('md5').update(text).digest('hex')})
}

async function api(auth, method, path, params = {}, body) {
  const query = method === 'GET' ? signed(params) : signed({}, body)
  const response = await fetch(`${pan}/v1/${path}?${query}`, {
    method, headers: {'X-Auth-Token': auth, ...(body && {'Content-Type': 'application/json'})}, body: body && JSON.stringify(body),
  })
  const result = await response.json().catch(() => ({}))
  if (result.code !== 1) throw Error(`${path}：${result.message ?? response.status}`)
  return result.data
}

async function shareLinks(auth) {
  const links = []
  for (let page = 1; ; page++) {
    const data = await api(auth, 'GET', 'share/list_all_share_links', {page: String(page), per_page: '100'})
    const items = Array.isArray(data) ? data : data?.list ?? []
    links.push(...items)
    if (items.length < 100) return links
  }
}

async function directLinks(auth, version, names) {
  const find = (links, name) => links.find(link => link.repo_id === repoId && link.path === `/${version}/${name}`
    && !link.is_dir && !link.is_expired && !link.password && link.download_link)
  let links = await shareLinks(auth)
  const missing = names.filter(name => !find(links, name))
  for (const name of missing) {
    await api(auth, 'POST', 'share/share', {}, {share_type: 'link', title: name, repo_id: repoId, path: `/${version}/${name}`, password: null, expire_date: null})
  }
  if (missing.length) links = await shareLinks(auth)
  return names.map(name => {
    const link = find(links, name)?.download_link
    if (!link || !link.startsWith('https://') || new URL(link).search) throw Error(`${name}：没有可用的下载链接`)
    return [name, link]
  })
}

async function login() {
  const {id} = client()
  const state = randomBytes(16).toString('hex')
  const url = `${pan}/oauth/authorize?${new URLSearchParams({client_id: id, redirect_uri: redirectUri, response_type: 'code', scope: 'file.share', state})}`
  const code = await new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const query = new URL(request.url, redirectUri).searchParams
      if (new URL(request.url, redirectUri).pathname !== '/callback') { response.writeHead(404).end(); return }
      response.writeHead(200, {'Content-Type': 'text/plain; charset=utf-8'}).end('网盘授权完成，可以关闭此页。')
      server.close()
      if (query.get('state') !== state) reject(Error('授权回调的 state 不匹配'))
      else if (!query.get('code')) reject(Error(`网盘拒绝授权：${query.get('error_description') ?? query.get('error')}`))
      else resolve(query.get('code'))
    }).listen(8765, '127.0.0.1')
    execFileSync('open', [url])
    console.error('已在浏览器打开网盘授权页，完成后回到这里。')
  })
  await token({grant_type: 'authorization_code', code, redirect_uri: redirectUri})
  console.error('已授权，refresh_token 已存入钥匙串。')
}

const [command, version, ...names] = process.argv.slice(2)
try {
  if (command === 'login') await login()
  else if (command === 'link' && version && names.length) {
    const auth = await accessToken()
    for (const [name, link] of await directLinks(auth, version, names)) console.log(`${name}=${link}`)
  } else {
    console.error('用法：node tools/release/pan-link.mjs login | link <版本> <文件名>...')
    process.exit(2)
  }
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
