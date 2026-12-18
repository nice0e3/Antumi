import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, lstatSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, open, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ATTACHMENT_ID_PATTERN, DISCUSSION_TEXT_ID_PATTERN, MAX_ATTACHMENT_BYTES, type AttachmentInfo } from '@antumi/protocol'
import { IMAGE_MIME, ImageError, inspectImage, type ImageFacts } from './image-file'
import { Rejection } from './rejection'

// Images only looked at, an issue's in the inbox, stay in memory up to this much, the oldest let go.
const HELD_BYTES = 64 * 1024 * 1024

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const renameConflict = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && (error.code === 'EPERM' || error.code === 'EEXIST')

function uploadFileName(name: string): string {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? ''
  const safe = base.replace(/[\x00-\x1f\x7f<>:"/\\|?*`$]/g, '_').replace(/^\.+/, '').replace(/[. ]+$/g, '').trim()
  const cleaned = safe || 'file'
  // A long tail after the last dot is part of the name, not an extension to keep whole.
  const found = path.extname(cleaned)
  const extension = found.length <= 16 ? found : ''
  const stem = extension ? cleaned.slice(0, -extension.length) : cleaned
  // Short enough that the whole path stays under Windows' 260 characters for the agents reading it.
  const room = Math.max(1, 100 - Buffer.byteLength(extension))
  let shortened = ''
  let used = 0
  for (const character of stem || 'file') {
    const bytes = Buffer.byteLength(character)
    if (used + bytes > room) break
    shortened += character
    used += bytes
  }
  return (shortened || 'file') + extension
}

// A stored image as an agent takes it: by path, or by its bytes read when asked for.
export type AttachmentFile = { id: string; mime: AttachmentInfo['mime']; path: string; read(): Uint8Array }

// Images by content: the file name is the sha256 of the (metadata-stripped) bytes, so the same
// picture is stored once however many tasks show it, and a name can never point outside the folder.
export class AttachmentStore {
  // Facts read from disk, keyed by id; files never change once written.
  private readonly infos = new Map<string, AttachmentInfo>()
  // Images held in memory only, oldest first.
  private readonly held = new Map<string, { info: AttachmentInfo; bytes: Uint8Array }>()
  private heldBytes = 0

  constructor(private readonly dir: string, private readonly heldLimit = HELD_BYTES) {}

  // The same, for a caller that cannot wait: an agent's output is read and logged in one go, and
  // an image in it must be stored before the log names it.
  putSync(input: Uint8Array): AttachmentInfo {
    const { facts, info } = this.prepare(input)
    const file = this.file(info.id)
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
      const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
      try {
        writeFileSync(tmp, facts.bytes, { mode: 0o600 })
        chmodSync(tmp, 0o600)
        try { renameSync(tmp, file) } catch (error) {
          if (!renameConflict(error) || !lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw error
        }
      } finally {
        rmSync(tmp, { force: true })
      }
    } else {
      // Stored again: fresh, so a sweep leaves it alone a while (attachment-sweep.ts).
      utimesSync(file, new Date(), new Date())
    }
    this.infos.set(info.id, info)
    return info
  }

  private prepare(input: Uint8Array): { facts: ImageFacts; info: AttachmentInfo } {
    if (input.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new Rejection('attachment-too-large', `images are limited to ${MAX_ATTACHMENT_BYTES} bytes`)
    }
    let facts: ImageFacts
    try {
      facts = inspectImage(input)
    } catch (error) {
      if (error instanceof ImageError) {
        throw new Rejection(`attachment-${error.problem}`, error.message)
      }
      throw error
    }
    const id = `${createHash('sha256').update(facts.bytes).digest('hex')}.${facts.format}`
    return { facts, info: { id, mime: IMAGE_MIME[facts.format], size: facts.bytes.byteLength, width: facts.width, height: facts.height } }
  }

  async put(input: Uint8Array): Promise<AttachmentInfo> {
    const { facts, info } = this.prepare(input)
    const { id } = info
    const file = this.file(id)
    if (!(await this.isFile(file))) {
      await this.writeOnce(file, facts.bytes)
    } else {
      // Stored again: fresh, so a sweep leaves it alone a while (attachment-sweep.ts).
      await utimes(file, new Date(), new Date()).catch(() => {})
    }
    this.infos.set(id, info)
    return info
  }

  // Read like a stored image while it is looked at, but never written: a preview leaves nothing on
  // disk. An agent cannot take it by path; what it is handed is stored with put().
  async hold(input: Uint8Array): Promise<AttachmentInfo> {
    const { facts, info } = this.prepare(input)
    if (await this.isFile(this.file(info.id))) {
      this.infos.set(info.id, info)
      return info
    }
    const earlier = this.held.get(info.id)
    if (earlier) {
      this.held.delete(info.id)
      this.heldBytes -= earlier.bytes.byteLength
    }
    this.held.set(info.id, { info, bytes: facts.bytes })
    this.heldBytes += facts.bytes.byteLength
    for (const [id, image] of this.held) {
      if (this.heldBytes <= this.heldLimit || id === info.id) break
      this.held.delete(id)
      this.heldBytes -= image.bytes.byteLength
    }
    return info
  }

  // A long paste, kept as a text file only the conversation's agent is let read without asking:
  // each conversation's under a folder of its own, by the hash of the text.
  async putText(conversationId: string, input: Uint8Array): Promise<string> {
    if (input.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new Rejection('attachment-too-large', `pasted text is limited to ${MAX_ATTACHMENT_BYTES} bytes`)
    }
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(input)
    } catch {
      throw new Rejection('attachment-not-text', 'pasted text is not UTF-8')
    }
    const dir = this.pastedTextDir(conversationId)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const file = path.join(dir, `pasted-${createHash('sha256').update(input).digest('hex')}.txt`)
    if (!(await this.isFile(file))) await this.writeOnce(file, input)
    return file
  }

  // A file the user picked for this conversation, kept under its folder so its agent may read it.
  async putFile(conversationId: string, name: string, input: Uint8Array): Promise<{ path: string; size: number }> {
    if (input.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new Rejection('attachment-too-large', `files are limited to ${MAX_ATTACHMENT_BYTES} bytes`)
    }
    const dir = path.join(this.pastedTextDir(conversationId), 'uploads')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const hash = createHash('sha256').update(input).digest('hex').slice(0, 16)
    const file = path.join(dir, `${hash}-${uploadFileName(name)}`)
    if (!(await this.isFile(file))) await this.writeOnce(file, input)
    else await utimes(file, new Date(), new Date())
    return { path: file, size: input.byteLength }
  }

  async putDiscussionText(input: Uint8Array): Promise<string> {
    if (input.byteLength > MAX_ATTACHMENT_BYTES) throw new Rejection('attachment-too-large')
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(input)
    } catch {
      throw new Rejection('attachment-not-text')
    }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text) || /^%PDF-|^\{\\rtf/i.test(text)) {
      throw new Rejection('attachment-not-text')
    }
    const id = `${createHash('sha256').update(input).digest('hex')}.discussion-text`
    const file = this.discussionTextPath(id)
    if (!(await this.isFile(file))) await this.writeOnce(file, input, 0o400)
    else await utimes(file, new Date(), new Date())
    return id
  }

  // Only the recipient's conversation receives a readable copy. The shared blob never appears
  // in an agent prompt or in its list of readable files.
  async shareDiscussionText(conversationId: string, id: string): Promise<string> {
    return this.shareDiscussionFile(conversationId, id, this.discussionTextPath(id), '.txt')
  }

  async shareDiscussionImage(conversationId: string, id: string): Promise<string> {
    return this.shareDiscussionFile(conversationId, id, this.file(id), path.extname(id))
  }

  private async shareDiscussionFile(conversationId: string, id: string, source: string, extension: string): Promise<string> {
    if (!(await this.isFile(source))) throw new Rejection('attachment-not-found')
    const dir = this.pastedTextDir(conversationId)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const key = createHash('sha256').update(conversationId).update(id).digest('hex')
    const file = path.join(dir, `discussion-${key}${extension}`)
    if (!(await this.isFile(file))) await this.writeOnce(file, { from: source }, 0o400)
    return file
  }

  async readDiscussionText(id: string, offset: number, length: number): Promise<Uint8Array> {
    const file = this.discussionTextPath(id)
    if (!(await this.isFile(file))) throw new Rejection('attachment-not-found')
    return this.readStored(file, offset, length)
  }

  assertStored(id: string): void {
    const file = DISCUSSION_TEXT_ID_PATTERN.test(id) ? this.discussionTextPath(id) : this.file(id)
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new Rejection('attachment-not-found')
  }

  private discussionTextPath(id: string): string {
    if (!DISCUSSION_TEXT_ID_PATTERN.test(id)) throw new Rejection('attachment-not-found')
    return path.join(this.dir, id)
  }

  private async writeOnce(file: string, contents: Uint8Array | { from: string }, mode = 0o600): Promise<void> {
    const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
    try {
      if (contents instanceof Uint8Array) await writeFile(tmp, contents, { mode })
      else await copyFile(contents.from, tmp)
      await chmod(tmp, mode)
      // On Windows the losing rename can fail. The destination is named by the same bytes, but
      // a directory, link or still-missing file is not a successful write.
      try { await rename(tmp, file) } catch (error) {
        if (!renameConflict(error) || !(await this.isFile(file))) throw error
      }
    } finally {
      await rm(tmp, { force: true })
    }
  }

  pastedTextDir(conversationId: string): string {
    if (!UUID.test(conversationId)) {
      throw new Rejection('conversation-not-found', `not a conversation id: ${conversationId}`)
    }
    return path.join(this.dir, 'pasted', conversationId)
  }

  async info(id: string): Promise<AttachmentInfo | null> {
    const cached = this.infos.get(id)
    if (cached) {
      return cached
    }
    const file = this.file(id)
    if (!(await this.isFile(file))) {
      return this.held.get(id)?.info ?? null
    }
    try {
      const facts = inspectImage(await readFile(file))
      const info: AttachmentInfo = { id, mime: IMAGE_MIME[facts.format], size: facts.bytes.byteLength, width: facts.width, height: facts.height }
      this.infos.set(id, info)
      return info
    } catch {
      // Something other than an image the store wrote sits under that name: treat it as missing.
      return null
    }
  }

  async read(id: string, offset: number, length: number): Promise<Uint8Array> {
    const file = this.file(id)
    if (!(await this.isFile(file))) {
      const image = this.held.get(id)
      if (image) return image.bytes.subarray(offset, offset + length)
      throw new Rejection('attachment-not-found', `no image ${id}`)
    }
    return this.readStored(file, offset, length)
  }

  private async readStored(file: string, offset: number, length: number): Promise<Uint8Array> {
    const handle = await open(file, 'r')
    try {
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, offset)
      return buffer.subarray(0, bytesRead)
    } finally {
      await handle.close()
    }
  }

  // Absolute path for handing to an agent, or null when the image is gone.
  async pathOf(id: string): Promise<string | null> {
    const file = this.file(id)
    return (await this.isFile(file)) ? file : null
  }

  // Whether the image is there is for info() to say first: this only names it. The format is in
  // the id, which was given from the bytes, so the type needs no reading.
  fileOf(id: string): AttachmentFile {
    const file = this.file(id)
    const mime = Object.entries(IMAGE_MIME).find(([format]) => id.endsWith(`.${format}`))?.[1]
    if (!mime) throw new Rejection('attachment-not-found', `not an image id: ${id}`)
    return {
      id,
      mime,
      path: file,
      read: () => {
        if (!lstatSync(file).isFile()) throw new Rejection('attachment-not-found', `no image ${id}`)
        return readFileSync(file)
      }
    }
  }

  private file(id: string): string {
    if (!ATTACHMENT_ID_PATTERN.test(id)) {
      throw new Rejection('attachment-not-found', `not an image id: ${id}`)
    }
    return path.join(this.dir, id)
  }

  // lstat, so a symlink planted under an image's name is not followed anywhere.
  private async isFile(file: string): Promise<boolean> {
    try {
      return (await lstat(file)).isFile()
    } catch {
      return false
    }
  }
}
