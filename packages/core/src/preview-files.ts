import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import path from 'node:path'
import { projectLocation } from './conversation-files'
import { Rejection } from './rejection'

// Some roots sit in a managed tree. Check every directory below its trusted anchor.
export type PreviewRoot = { path: string; anchor?: string }

async function directories(file: string, root: string): Promise<boolean> {
  let parent = path.dirname(file)
  while (parent !== root) {
    const info = await lstat(parent)
    if (!info.isDirectory() || info.isSymbolicLink()) return false
    const next = path.dirname(parent)
    if (next === parent) return false
    parent = next
  }
  return true
}

export async function previewFile(file: string, roots: readonly PreviewRoot[], limit: number, read: boolean, exact?: string): Promise<{ path: string; bytes: Buffer } | null> {
  if (!path.isAbsolute(file) || path.normalize(file) !== file || file.includes('\0')) throw new Rejection('visualization-path-invalid')
  const { root } = projectLocation(file, roots.map((each) => each.path))
  const boundary = root ? roots.find((each) => each.path === root)?.anchor ?? root : exact === file ? path.parse(file).root : null
  if (!boundary) throw new Rejection('visualization-outside-workspace')
  try {
    const realRoot = await realpath(boundary)
    const candidate = path.join(realRoot, path.relative(boundary, file))
    if (!await directories(candidate, realRoot)) throw new Rejection('visualization-path-invalid')
    const before = await lstat(candidate)
    if (!before.isFile() || before.isSymbolicLink()) throw new Rejection('visualization-path-invalid')
    if (before.size > limit) throw new Rejection('visualization-too-large')
    const handle = await open(candidate, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.ino !== before.ino || info.dev !== before.dev || !await directories(candidate, realRoot)) throw new Rejection('visualization-path-invalid')
      if (info.size > limit) throw new Rejection('visualization-too-large')
      if (!read) return { path: file, bytes: Buffer.alloc(0) }
      const buffer = Buffer.alloc(Math.min(info.size + 1, limit + 1))
      let length = 0
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null)
        if (!bytesRead) break
        length += bytesRead
      }
      if (length > limit) throw new Rejection('visualization-too-large')
      if (length > info.size) throw new Rejection('visualization-unreadable')
      return { path: file, bytes: buffer.subarray(0, length) }
    } finally { await handle.close() }
  } catch (error) {
    if (error instanceof Rejection) throw error
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null
    throw new Rejection('visualization-unreadable')
  }
}
