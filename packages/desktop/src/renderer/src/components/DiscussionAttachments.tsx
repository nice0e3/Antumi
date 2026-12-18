import { useState, type ClipboardEvent, type Dispatch, type DragEvent, type SetStateAction } from 'react'
import { ATTACHMENT_CHUNK_BYTES, DISCUSSION_TEXT_EXTENSIONS, DiscussionTextName, IMAGE_MIME_TYPES, MAX_ATTACHMENT_BYTES, MAX_DISCUSSION_FILES, type ChatImage, type DiscussionTextFile } from '@antumi/protocol'
import { uploadAttachment } from '../attachment-images'
import { base64ToBytes } from '../base64'
import { perform, useCore } from '../core-store'
import { t } from '../i18n'
import { ChatAddMenu, ChatImageStrip, useImageUploads } from './ChatImages'
import { CloseIcon, DocumentIcon } from './icons'

const ACCEPT = [...IMAGE_MIME_TYPES, ...DISCUSSION_TEXT_EXTENSIONS].join(',')
const image = (file: File) => IMAGE_MIME_TYPES.some((mime) => file.type === mime)

type DraftAttachments = {
  images: ChatImage[]
  files: DiscussionTextFile[]
  setImages: Dispatch<SetStateAction<ChatImage[]>>
  setFiles: Dispatch<SetStateAction<DiscussionTextFile[]>>
  uploading: boolean
  upload: (run: () => Promise<void>) => Promise<void>
}

export function useDiscussionAttachments(busy: boolean, draft?: DraftAttachments) {
  const enabled = useCore((state) => state.rpc?.features.includes('discussion-attachments') ?? false)
  const [localImages, setLocalImages] = useState<ChatImage[]>([])
  const [localFiles, setLocalFiles] = useState<DiscussionTextFile[]>([])
  const [uploading, setUploading] = useState(false)
  const files = draft?.files ?? localFiles
  const setFiles = draft?.setFiles ?? setLocalFiles
  const pictures = useImageUploads(draft?.images ?? localImages, draft?.setImages ?? setLocalImages)
  const waiting = uploading || pictures.uploading > 0 || (draft?.uploading ?? false)

  const uploadTexts = async (texts: File[], onUploaded?: () => void) => {
    if (!texts.length) return
    setUploading(true)
    try {
      const added = [...files]
      for (const file of texts) {
        if (added.length >= MAX_DISCUSSION_FILES) {
          useCore.setState({ error: t('DiscussionAttachments.limit', { count: MAX_DISCUSSION_FILES }) })
          break
        }
        if (!DiscussionTextName.safeParse(file.name).success) {
          useCore.setState({ error: t('DiscussionAttachments.unsupported', { name: file.name }) })
          continue
        }
        if (file.size > MAX_ATTACHMENT_BYTES) {
          useCore.setState({ error: t('attachmentImages.exceeds10mbAndWasNotAdded', { value1: file.name }) })
          continue
        }
        const uploaded = await perform(async (rpc) => {
          const uploadId = await uploadAttachment(rpc, new Uint8Array(await file.arrayBuffer()))
          return rpc.call('attachments.commitDiscussionText', { uploadId, name: file.name })
        })
        if (!uploaded) continue
        if (!added.some((each) => each.id === uploaded.id && each.name === uploaded.name)) {
          added.push(uploaded)
          setFiles([...added])
        }
        onUploaded?.()
      }
    } finally {
      setUploading(false)
    }
  }

  const add = async (picked: File[], onTextUploaded?: () => void) => {
    if (!enabled || busy || waiting) return
    const upload = async () => {
      const images = picked.filter(image)
      await Promise.all([images.length ? pictures.add(images) : undefined, uploadTexts(picked.filter((file) => !image(file)), onTextUploaded)])
    }
    await (draft ? draft.upload(upload) : upload())
  }

  const take = (event: ClipboardEvent | DragEvent, data: DataTransfer) => {
    if (!enabled || !data.files.length) return
    event.preventDefault()
    void add([...data.files])
  }
  return {
    enabled, waiting,
    addText: (file: File, onUploaded: () => void) => add([file], onUploaded),
    hasAttachments: pictures.images.length > 0 || files.length > 0,
    value: { ...(pictures.images.length ? { images: pictures.images.map(({ id }) => id) } : {}), ...(files.length ? { files } : {}) },
    clear: () => { (draft?.setImages ?? setLocalImages)([]); setFiles([]) },
    handlers: {
      onPaste: (event: ClipboardEvent) => take(event, event.clipboardData),
      onDragOver: (event: DragEvent) => {
        if (enabled && event.dataTransfer.types.includes('Files')) event.preventDefault()
      },
      onDrop: (event: DragEvent) => take(event, event.dataTransfer)
    },
    picker: enabled ? <ChatAddMenu disabled={busy || waiting} onAdd={pictures.add} onFiles={(files) => void add(files)} accept={ACCEPT} fileLabel={t('DiscussionAttachments.add')} /> : null,
    preview: <>
      <ChatImageStrip images={pictures.images} uploading={pictures.uploading} onRemove={busy || draft?.uploading ? undefined : pictures.remove} />
      <DiscussionFiles files={files} onRemove={busy || uploading || draft?.uploading ? undefined : (file) => setFiles((current) => current.filter((each) => each !== file))} />
      {(uploading || (draft?.uploading && !pictures.uploading)) && <span className="image-uploading discussion-files" role="status">{t('DiscussionAttachments.uploading')}</span>}
    </>
  }
}

type Attachments = { postId: string; images?: readonly ChatImage[]; files?: readonly DiscussionTextFile[] }

async function downloadText(id: string, postId: string, file: DiscussionTextFile) {
  const parts = await perform(async (rpc) => {
    const parts: Uint8Array<ArrayBuffer>[] = []
    for (let offset = 0; offset <= MAX_ATTACHMENT_BYTES; offset += ATTACHMENT_CHUNK_BYTES) {
      const { data } = await rpc.call('discussions.readText', { id, postId, fileId: file.id, offset, length: ATTACHMENT_CHUNK_BYTES })
      const bytes = base64ToBytes(data)
      parts.push(bytes)
      if (bytes.length < ATTACHMENT_CHUNK_BYTES) break
    }
    return parts
  })
  if (!parts) return
  const url = URL.createObjectURL(new Blob(parts, { type: 'text/plain;charset=utf-8' }))
  const link = Object.assign(document.createElement('a'), { href: url, download: file.name })
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function DiscussionFiles({ files, onOpen, onRemove }: {
  files: readonly DiscussionTextFile[]
  onOpen?: (file: DiscussionTextFile) => void
  onRemove?: (file: DiscussionTextFile) => void
}) {
  if (!files.length) return null
  return (
    <div className="discussion-files">
      {files.map((file) => (
        <span key={`${file.id}:${file.name}`} className="discussion-file">
          <DocumentIcon />
          {onOpen ? <button type="button" className="link-button" onClick={() => onOpen(file)}>{file.name}</button> : <span>{file.name}</span>}
          {onRemove && (
            <button type="button" className="icon-button" aria-label={t('DiscussionAttachments.remove', { name: file.name })} onClick={() => onRemove(file)}>
              <CloseIcon />
            </button>
          )}
        </span>
      ))}
    </div>
  )
}

export function DiscussionAttachments({ id, postId, images = [], files = [] }: Attachments & { id: string }) {
  return <>
    <ChatImageStrip images={images} />
    <DiscussionFiles files={files} onOpen={(file) => void downloadText(id, postId, file)} />
  </>
}
