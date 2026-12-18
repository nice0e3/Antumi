import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { buffer } from 'node:stream/consumers'
import { GIT_MISSING_DETAIL, writeGit } from './git-repository'
import { gitMissing } from './git-workspaces'
import { Rejection } from './rejection'
import { MAX_BUNDLE_BYTES, safeSkillSegments } from './skill-bundle'

const RESOURCES = ['scripts', 'references', 'assets']
const MAX_ENTRIES = 2048
const invalidFolder = () => new Rejection('skills-invalid-folder', '请选择直接包含 SKILL.md 的普通技能文件夹')

function readFailure(error: unknown): never {
  if (error instanceof Error && 'code' in error && ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(String(error.code))) {
    throw new Rejection('skills-folder-unreadable', '找不到技能文件夹或无法读取，请检查原路径和权限')
  }
  throw error
}

function contains(parent: string, child: string): boolean {
  const rel = path.relative(parent, child)
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

// Keep the source out of anything the library might replace or remove, and vice versa.
export async function skillFolder(input: string, library: string): Promise<string> {
  if (!path.isAbsolute(input) || input.includes('\0')) throw invalidFolder()
  const dir = path.resolve(input)
  if (!(await lstat(dir).catch(readFailure)).isDirectory()) throw invalidFolder()
  const folder = await realpath(dir).catch(readFailure)
  const root = await realpath(library).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return path.resolve(library)
  })
  if (contains(root, folder) || contains(folder, root) || contains(dir, library)) throw invalidFolder()
  return folder
}

// Only copy a skill's own resources. The selected folder may also be a checkout, with
// credentials, unrelated files and other skills beside SKILL.md.
async function readSnapshot(folder: string): Promise<Buffer> {
  // A fixed identity and date make the same files produce the same pin. The preview ref
  // never moves HEAD. Import bytes directly so Git cannot apply host-configured filters.
  const parts: Buffer[] = [Buffer.from('commit refs/antumi/preview\ncommitter Antumi <skills@antumi.local> 1 +0000\ndata 5\nSkill\n')]
  let left = MAX_BUNDLE_BYTES / 2 // Each file goes into both bundle layouts.
  let entries = 0
  const add = async (rel: string) => {
    const source = path.join(folder, rel)
    const before = await lstat(source)
    if (!before.isFile() || before.nlink !== 1) throw invalidFolder()
    if (before.size > left) throw new Rejection('skills-too-large', '技能文件过大')
    const file = await open(source, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
    try {
      const info = await file.stat()
      if (info.dev !== before.dev || info.ino !== before.ino || await realpath(source) !== source) throw invalidFolder()
      const data = await buffer(file.createReadStream({ autoClose: false, end: before.size }))
      if (data.length !== before.size) throw invalidFolder()
      left -= data.length
      parts.push(Buffer.from(`M ${info.mode & 0o111 ? '100755' : '100644'} inline ${JSON.stringify(rel)}\ndata ${data.length}\n`), data, Buffer.from('\n'))
    } finally { await file.close() }
  }
  const walk = async (rel: string) => {
    const parent = path.join(folder, rel)
    if (await realpath(parent) !== parent) throw invalidFolder()
    for (const entry of await readdir(parent, { withFileTypes: true })) {
      if (++entries > MAX_ENTRIES) throw new Rejection('skills-too-large', '技能文件过多')
      if (entry.name.startsWith('.') || ['node_modules', 'vendor', '__pycache__'].includes(entry.name)) continue
      const name = `${rel}/${entry.name}`
      if (!safeSkillSegments(name) || /[\x00-\x1f]/.test(name)) throw invalidFolder()
      if (entry.isDirectory()) await walk(name)
      else if (entry.isFile()) await add(name)
    }
  }
  if (await realpath(folder) !== folder) throw invalidFolder()
  const root = await readdir(folder, { withFileTypes: true })
  if (!root.some((entry) => entry.name === 'SKILL.md' && entry.isFile())) throw invalidFolder()
  await add('SKILL.md')
  for (const entry of root) if (entry.isDirectory() && RESOURCES.includes(entry.name)) await walk(entry.name)
  parts.push(Buffer.from('\ndone\n'))
  return Buffer.concat(parts)
}

export async function snapshotSkillFolder(dir: string, folder: string): Promise<string> {
  const snapshot = await readSnapshot(folder).catch(readFailure)
  await new Promise<void>((resolve, reject) => {
    const child = execFile('git', ['-C', dir, '--git-dir=.git', 'fast-import', '--quiet', '--force', '--done'], { windowsHide: true, timeout: 120_000 }, (error) => {
      if (error) reject(new Rejection('git-operation-failed', gitMissing(error) ? GIT_MISSING_DETAIL : '无法保存技能快照'))
      else resolve()
    })
    child.stdin?.on('error', reject).end(snapshot)
  })
  return writeGit(dir, ['--git-dir=.git', 'rev-parse', 'refs/antumi/preview'])
}
