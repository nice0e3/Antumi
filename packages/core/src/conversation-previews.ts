import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { MAX_AGENT_PREVIEW_BYTES, PREVIEW_EXTENSIONS } from '@antumi/protocol'
import { projectLocation } from './conversation-files'
import { previewFile, type PreviewRoot } from './preview-files'
import { Rejection } from './rejection'

const RESOURCE_EXTENSIONS = new Set([...PREVIEW_EXTENSIONS, 'css', 'js', 'mjs', 'json', 'txt', 'ico', 'avif', 'bmp', 'woff', 'woff2', 'ttf', 'otf'])
const extension = (file: string) => path.extname(file).slice(1).toLowerCase()

// File paths in custom-scheme URLs use slashes even when core is on Windows.
function previewPath(file: string): string {
  const native = process.platform === 'win32' ? file.replace(/^\/(?=[a-zA-Z]:\/)/, '').replaceAll('/', '\\') : file
  if (!path.isAbsolute(native) || path.normalize(native) !== native || native.includes('\0')) throw new Rejection('visualization-path-invalid')
  return native
}

export class ConversationPreviews {
  private readonly grants = new Map<string, Map<string, string>>()

  constructor(private readonly roots: (id: string) => PreviewRoot[]) {}

  granted(id: string, file: string): string | undefined {
    if (!path.isAbsolute(file) && !(process.platform === 'win32' && /^\/[a-zA-Z]:\//.test(file))) return undefined
    return this.grants.get(id)?.get(previewPath(file))
  }

  async grant(id: string, file: string): Promise<void> {
    file = previewPath(file)
    if (!PREVIEW_EXTENSIONS.has(extension(file))) throw new Rejection('visualization-path-invalid')
    this.roots(id)
    const real = await realpath(file).catch(() => null)
    if (!real) throw new Rejection('visualization-unreadable')
    const [named, resolved] = await Promise.all([lstat(file).catch(() => null), lstat(real).catch(() => null)])
    if (!named?.isFile() || named.ino !== resolved?.ino || named.dev !== resolved.dev) throw new Rejection('visualization-path-invalid')
    if (!await previewFile(real, [], MAX_AGENT_PREVIEW_BYTES, false, real)) throw new Rejection('visualization-unreadable')
    if (!this.grants.has(id)) this.grants.set(id, new Map())
    this.grants.get(id)?.set(file, real)
  }

  async check(id: string, entry: string): Promise<{ external: boolean }> {
    const found = await this.file(id, entry, undefined, false)
    if (!found) throw new Rejection('visualization-unreadable', '找不到可预览的文件')
    return { external: found.external }
  }

  async read(id: string, entry: string, resource?: string): Promise<Buffer | null> {
    return (await this.file(id, entry, resource, true))?.bytes ?? null
  }

  private async file(id: string, entry: string, resource: string | undefined, read: boolean) {
    entry = previewPath(entry)
    if (!PREVIEW_EXTENSIONS.has(extension(entry))) throw new Rejection('visualization-path-invalid')
    const roots = this.roots(id)
    const file = resource === undefined ? entry : previewPath(resource)
    if (!RESOURCE_EXTENSIONS.has(extension(file))) throw new Rejection('visualization-path-invalid')
    const external = !projectLocation(entry, roots.map((each) => each.path)).root
    const exact = external ? this.granted(id, entry) : undefined
    if (external && (!exact || file !== entry)) throw new Rejection('visualization-outside-workspace')
    const found = await previewFile(exact ?? file, external ? [] : roots, MAX_AGENT_PREVIEW_BYTES, read, exact)
    return found ? { ...found, external } : null
  }
}
