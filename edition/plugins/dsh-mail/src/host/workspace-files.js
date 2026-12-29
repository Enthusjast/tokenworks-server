import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { sanitizeFilename } from './sanitize.js'

function workspaceOf(exec) {
  const cwd = exec.agent?.session?.header?.cwd
  if (typeof cwd !== 'string' || cwd === '' || !isAbsolute(cwd)) {
    throw new Error('This mail operation requires a session with an absolute workspace path')
  }
  return cwd
}

function within(parent, child) {
  const path = relative(resolve(parent), resolve(child))
  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path))
}

async function ensureManagedAttachmentDirectory(workspaceProcessPath) {
  let current = resolve(workspaceProcessPath)
  for (const segment of ['.dsh-mail-assistant', 'attachments']) {
    current = join(current, segment)
    let info
    try {
      info = await lstat(current)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      try {
        await mkdir(current, { mode: 0o700 })
      } catch (createError) {
        if (createError?.code !== 'EEXIST') throw createError
      }
      info = await lstat(current)
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error('Attachment destination resolves outside the session workspace')
    }
  }
  return current
}

export async function readWorkspaceAttachments(ctx, paths, exec, maxBytes) {
  if (paths === undefined) return []
  if (!Array.isArray(paths) || paths.length > 10 || paths.some(path => typeof path !== 'string' || path.trim() === '')) {
    throw new Error('attachments must be an array of at most 10 non-empty workspace paths')
  }
  const workspace = workspaceOf(exec)
  const workspaceTarget = await ctx.fs.resolve(workspace, { signal: exec.signal })
  // Relative attachments follow the official working_directory tool. Changing
  // directory does not extend this operation's original workspace boundary.
  const cwd = ctx.get?.('workingDirectory')?.get(exec.agent.session) ?? workspace
  const attachments = []
  let total = 0
  for (const raw of paths) {
    const target = await ctx.fs.resolve(raw.trim(), { cwd, signal: exec.signal })
    if (!ctx.fs.contains(workspaceTarget, target)) throw new Error(`Attachment is outside the session workspace: ${raw}`)
    const info = await ctx.fs.stat(target, exec.signal)
    if (info === undefined || info.type !== 'file') throw new Error(`Attachment is not a regular file: ${raw}`)
    const remaining = maxBytes - total
    const declaredSize = Number(info.size ?? 0)
    if (!Number.isFinite(declaredSize) || declaredSize < 0 || declaredSize > remaining) {
      throw new Error(`Attachments exceed the configured ${maxBytes} byte limit`)
    }
    const bytes = Buffer.from(await ctx.fs.readBytes(target, exec.signal, remaining))
    if (bytes.length > remaining) {
      throw new Error(`Attachments exceed the configured ${maxBytes} byte limit`)
    }
    total += bytes.length
    attachments.push({ filename: sanitizeFilename(raw), content: bytes })
  }
  return attachments
}

export async function writeWorkspaceAttachment(ctx, file, exec) {
  const workspace = workspaceOf(exec)
  const workspaceTarget = await ctx.fs.resolve(workspace, { signal: exec.signal })
  const directoryTarget = await ctx.fs.resolve('.dsh-mail-assistant/attachments', { cwd: workspace, signal: exec.signal })
  if (!ctx.fs.contains(workspaceTarget, directoryTarget)) throw new Error('Attachment destination escaped the session workspace')

  const workspaceProcessPath = ctx.fs.processPath(workspaceTarget)
  const directoryProcessPath = ctx.fs.processPath(directoryTarget)
  if (!within(workspaceProcessPath, directoryProcessPath)) throw new Error('Filesystem provider cannot expose a safe local attachment destination')
  const managedDirectory = await ensureManagedAttachmentDirectory(workspaceProcessPath)
  if (resolve(managedDirectory) !== resolve(directoryProcessPath)) {
    throw new Error('Attachment destination resolves outside the session workspace')
  }

  // Re-check the real paths after creation so a pre-existing symlink/junction
  // cannot redirect attachment writes outside the session workspace.
  const [realWorkspace, realDirectory] = await Promise.all([
    realpath(workspaceProcessPath),
    realpath(directoryProcessPath),
  ])
  if (!within(realWorkspace, realDirectory)) throw new Error('Attachment destination resolves outside the session workspace')

  // 只在批准后、路径通过检查时创建，已有文件保持不变。
  await writeFile(join(realDirectory, '..', '.gitignore'), '*\n', { flag: 'wx', mode: 0o600 }).catch(() => {})
  const filename = `${randomUUID()}-${sanitizeFilename(file.filename)}`
  const destination = join(realDirectory, filename)
  if (!within(realDirectory, destination)) throw new Error('Invalid attachment filename')
  await writeFile(destination, file.bytes, { flag: 'wx', mode: 0o600 })
  return destination
}

export const internals = Object.freeze({ workspaceOf, within })
