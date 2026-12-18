import { lstat } from 'node:fs/promises'
import path from 'node:path'

export function packagePath(root: string, name: string): string {
  if (!name || name.includes('\\') || name.includes(':') || name.startsWith('/') || name.split('/').some((part) => part === '..' || part === '.' || /[. ]$/.test(part))) throw new Error('插件包包含不安全的路径')
  const resolved = path.resolve(root, name)
  if (!resolved.startsWith(`${path.resolve(root)}${path.sep}`)) throw new Error('插件路径越界')
  return resolved
}

// What a declared path names inside the package, or null when it is missing; no part of it may be a link.
export async function packageEntry(root: string, name: string) {
  packagePath(root, name)
  let current = root
  let info = null
  for (const part of name.split('/')) {
    current = path.join(current, part)
    info = await lstat(current).catch(() => null)
    if (!info) return null
    if (info.isSymbolicLink()) throw new Error('插件包不允许符号链接')
  }
  return info
}

