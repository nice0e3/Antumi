import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AttachmentStore } from './attachment-store'
import { AttachmentUploads } from './attachment-uploads'
import { fakeConnection } from './fake-connection'
import { pngBytes } from './image-fixtures'

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

describe('AttachmentUploads', () => {
  let dir: string
  let uploads: AttachmentUploads

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-uploads-'))
    uploads = new AttachmentUploads(new AttachmentStore(dir), 30)
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('assembles chunks in order and stores the result on commit', async () => {
    const owner = fakeConnection()
    const image = pngBytes(8, 8)
    const id = uploads.begin(owner, image.byteLength)
    uploads.append(owner, id, 0, b64(image.subarray(0, 20)))
    expect(() => uploads.append(owner, id, 0, b64(image.subarray(20)))).toThrow(/expected offset 20/)
    uploads.append(owner, id, 20, b64(image.subarray(20)))
    expect(await uploads.commit(owner, id)).toMatchObject({ width: 8, height: 8, mime: 'image/png' })
    await expect(uploads.commit(owner, id)).rejects.toMatchObject({ reason: 'attachment-upload-not-found' })
  })

  it('commits an upload as a conversation\'s pasted text', async () => {
    const owner = fakeConnection()
    const text = Buffer.from('x'.repeat(5000))
    const id = uploads.begin(owner, text.byteLength)
    uploads.append(owner, id, 0, b64(text))
    const file = await uploads.commitText(owner, id, '0b5c3a1e-7f2d-4c8e-9a61-2d4f8e7c1b30')
    expect(file.startsWith(path.join(dir, 'pasted', '0b5c3a1e-7f2d-4c8e-9a61-2d4f8e7c1b30'))).toBe(true)
    await expect(uploads.commitText(owner, id, '0b5c3a1e-7f2d-4c8e-9a61-2d4f8e7c1b30')).rejects.toMatchObject({ reason: 'attachment-upload-not-found' })
  })

  it('commits an upload as a conversation\'s file', async () => {
    const owner = fakeConnection()
    const bytes = Buffer.from('%PDF-1.7\nreport\n')
    const id = uploads.begin(owner, bytes.byteLength)
    uploads.append(owner, id, 0, b64(bytes))
    const conversation = '0b5c3a1e-7f2d-4c8e-9a61-2d4f8e7c1b30'
    const file = await uploads.commitFile(owner, id, conversation, 'report.pdf')
    expect(file.size).toBe(bytes.byteLength)
    expect(file.path.startsWith(path.join(dir, 'pasted', conversation, 'uploads'))).toBe(true)
    expect(readFileSync(file.path)).toEqual(bytes)
    await expect(uploads.commitFile(owner, id, conversation, 'report.pdf')).rejects.toMatchObject({ reason: 'attachment-upload-not-found' })
  })

  it('commits group text uploads with the original name, including empty text', async () => {
    const owner = fakeConnection()
    const text = Buffer.from('# 你好\r\n')
    const id = uploads.begin(owner, text.length)
    uploads.append(owner, id, 0, b64(text))
    await expect(uploads.commitDiscussionText(owner, id, '原稿.MD')).resolves.toEqual({
      id: expect.stringMatching(/\.discussion-text$/), name: '原稿.MD'
    })
    await expect(uploads.commitDiscussionText(owner, uploads.begin(owner, 0), 'empty.txt')).resolves.toMatchObject({ name: 'empty.txt' })
  })

  it.each([Buffer.from([0xff, 0xfe]), Buffer.from('plain\0binary'), Buffer.from('%PDF-1.7\n')])('rejects a binary payload in a group text upload', async (bytes) => {
    const owner = fakeConnection()
    const id = uploads.begin(owner, bytes.length)
    uploads.append(owner, id, 0, b64(bytes))
    await expect(uploads.commitDiscussionText(owner, id, 'fake.txt')).rejects.toMatchObject({ reason: 'attachment-not-text' })
  })

  it('keeps an upload to its own connection, and to what it declared', async () => {
    const owner = fakeConnection()
    const id = uploads.begin(owner, 10)
    expect(() => uploads.append(fakeConnection(), id, 0, b64(new Uint8Array(4)))).toThrow(/no such upload/)
    expect(() => uploads.append(owner, id, 0, b64(new Uint8Array(11)))).toThrow(/past the declared size/)
    uploads.append(owner, id, 0, b64(new Uint8Array(4)))
    await expect(uploads.commit(owner, id)).rejects.toMatchObject({ reason: 'attachment-incomplete' })
  })

  it('limits uploads per connection and drops them when it closes or goes quiet', async () => {
    const owner = fakeConnection()
    const ids = [uploads.begin(owner, 4), uploads.begin(owner, 4), uploads.begin(owner, 4)]
    expect(() => uploads.begin(owner, 4)).toThrow(/too many uploads/)
    owner.close()
    expect(() => uploads.append(owner, ids[0] ?? '', 0, b64(new Uint8Array(4)))).toThrow(/no such upload/)
    const quiet = uploads.begin(owner, 4)
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(() => uploads.append(owner, quiet, 0, b64(new Uint8Array(4)))).toThrow(/no such upload/)
  })
})
