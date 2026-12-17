import path from 'node:path'

/** Validate a generator's external relative path before filesystem authorization. */
export function normalizeArtifactRelativePath(value) {
  const raw = value.trim().replaceAll('\\', '/')
  if (raw.length === 0) throw new Error('relative_path must not be empty')
  if (raw.startsWith('/') || /^[a-z]:/iu.test(raw) || raw.includes('\0')) throw new Error('relative_path must be project-relative')
  const normalized = path.posix.normalize(raw)
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) throw new Error('artifact must stay inside the current workspace')
  return normalized
}
