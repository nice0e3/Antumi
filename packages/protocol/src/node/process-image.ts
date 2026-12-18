import { execFile } from 'node:child_process'
import { readlink, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export type ProcessImage = { executable: string; inode: string | null }

// The inode of a loaded image does not change for the life of this process. The path can, after
// a bundle is renamed, so only the inode is kept.
let selfInode: Promise<string | null> | undefined

// The file this process is actually running. After a macOS bundle is renamed, argv and
// process.execPath can still name the original path, which now belongs to a different copy.
// Inspecting another PID never falls back to this process: a failed read is unknown.
export async function processImage(pid = process.pid): Promise<ProcessImage> {
  const image = await readImage(pid)
  if (pid !== process.pid) return image ?? { executable: '', inode: null }
  const current = image ?? { executable: process.execPath, inode: await inodeOf(process.execPath) }
  selfInode ??= Promise.resolve(current.inode)
  return { executable: current.executable, inode: await selfInode }
}

async function readImage(pid: number): Promise<ProcessImage | null> {
  if (process.platform === 'linux') {
    try {
      const executable = (await readlink(`/proc/${pid}/exe`)).replace(/ \(deleted\)$/, '')
      return { executable, inode: await inodeOf(`/proc/${pid}/exe`) }
    } catch {
      return null
    }
  }
  if (process.platform === 'darwin') return darwinImage(pid)
  return null
}

async function inodeOf(path: string): Promise<string | null> {
  try {
    return String((await stat(path)).ino)
  } catch {
    return null
  }
}

async function darwinImage(pid: number): Promise<ProcessImage | null> {
  try {
    const { stdout } = await execFileAsync('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'txt', '-Fin'], {
      encoding: 'utf8',
      timeout: 2000,
      maxBuffer: 1024 * 1024
    })
    const wanted = pid === process.pid ? basename(process.execPath) : ''
    let inode: string | null = null
    let fallback: ProcessImage | null = null
    for (const line of stdout.split('\n')) {
      if (line.startsWith('i')) inode = line.slice(1) || null
      else if (line.startsWith('n')) {
        const executable = line.slice(1)
        const image = { executable, inode }
        if (!fallback && executable.includes('/MacOS/')) fallback = image
        if (wanted && basename(executable) === wanted) return image
        if (!wanted && !fallback && executable.startsWith('/') && !executable.endsWith('.dylib')) fallback = image
      }
    }
    return fallback
  } catch {
    return null
  }
}
