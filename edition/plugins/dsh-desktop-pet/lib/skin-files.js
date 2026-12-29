import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DEFAULT_SKIN, LIMITS, imageProblem, normalizeSkin } from './skin.js'

const MIME = { svg: 'image/svg+xml', png: 'image/png', webp: 'image/webp' }

async function regularSize(directory, file) {
  const info = await lstat(join(directory, file))
  if (!info.isFile()) throw new Error(`形象包无效：${file} 必须是普通文件`)
  return info.size
}

async function checkedImage(directory, file) {
  const data = await readFile(join(directory, file))
  const problem = imageProblem(file, data)
  if (problem) throw new Error(`形象包无效：${file} ${problem}`)
  return data
}

async function skinImage(directory, file) {
  // 预览可能在启动很久后才读取，重新检查实际文件。
  if (await regularSize(directory, file) > LIMITS.packageBytes) throw new Error('形象包无效：超过 20 MB')
  const data = await checkedImage(directory, file)
  return `data:${MIME[file.split('.').pop().toLowerCase()]};base64,${data.toString('base64')}`
}

export async function readActionPreview(directory, skin, action) {
  if (!Object.hasOwn(skin.animations, action)) throw new Error('Unknown pet action')
  const animation = skin.animations[action]
  const files = [...new Set(animation.frames.map(frame => frame.file))]
  const images = await Promise.all(files.map(async file => ({ file, src: await skinImage(directory, file) })))
  return { frame: skin.frame, badge: skin.badge, pixelated: skin.pixelated, animation, images }
}

/** Read one skin directory: manifest, every referenced image and the limits. */
export async function readSkin(directory, { strict = false } = {}) {
  let total = await regularSize(directory, 'skin.json')
  if (total > LIMITS.manifestBytes) throw new Error('形象包无效：skin.json 过大')
  const skin = normalizeSkin(JSON.parse(await readFile(join(directory, 'skin.json'), 'utf8')), { strict })
  for (const name of skin.files) {
    total += await regularSize(directory, name)
    if (total > LIMITS.packageBytes) throw new Error('形象包无效：超过 20 MB')
    await checkedImage(directory, name)
  }
  return skin
}

/** Small card image for the settings page: the first idle frame. */
export async function skinPreview(directory, skin) {
  const { file, crop } = skin.animations.idle.frames[0]
  return { src: await skinImage(directory, file), crop: crop ?? null }
}

/**
 * Built-in skins ship inside this package and are checked strictly. One
 * invalid directory is reported and skipped; the others stay available.
 */
export async function readBuiltinSkins(root, warn) {
  const skins = new Map()
  // The default character and its palettes come first, the others by id.
  const rank = name => name.startsWith(DEFAULT_SKIN) ? 0 : 1
  const entries = (await readdir(root, { withFileTypes: true })).sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const directory = join(root, entry.name)
    try {
      const skin = await readSkin(directory, { strict: true })
      if (skin.id !== entry.name) throw new Error(`形象包无效：id ${skin.id} 与目录名不同`)
      // 保留已校验的清单。并发请求共用一次读取，结束后不再持有整张图的 Base64。
      let pending
      skins.set(skin.id, { skin, loadPreview() {
        return pending ??= skinPreview(directory, skin).finally(() => { pending = undefined })
      } })
    } catch (error) { warn(`desktop-pet: skipped ${entry.name}: ${error.message}`) }
  }
  return skins
}
