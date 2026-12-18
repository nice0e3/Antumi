import { useRef, useState } from 'react'
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native'
import { X } from 'lucide-react-native'
import * as DocumentPicker from 'expo-document-picker'
import { File as ExpoFile } from 'expo-file-system'
import * as ImagePicker from 'expo-image-picker'
import { MAX_ATTACHMENT_BYTES, MAX_CHAT_FILES } from '@antumi/protocol'
import { t } from '../i18n'
import { computerOf, isCurrentPairing, uploadImage, type DraftImage } from '../session'
import type { Computer } from '../storage'
import { radius, space, useTheme } from '../theme'
import { ChatFileCard, ChatImageView } from './chat'
import { ChoiceList, Sheet } from './sheet'

// The ＋ of a composer: a picture from the library, stored on the computer at once, or files from
// the phone, each checked against the size limit and handed on. Shared by the chat and the new sheet.

type Picked = { uri: string; name: string; size: number }

export async function bytesWithin(file: ExpoFile, limit: number): Promise<Uint8Array | null> {
  const reader = file.readableStream().getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

const tooLarge = () => Alert.alert(t('fileTooLarge', { size: `${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB` }))

export function useAttachmentPicker({ images, files }: {
  images: { count: () => number; max: number; add: (image: DraftImage & { name: string }) => void }
  // Left out where files are not taken. add gets the bytes where they had to be read to learn the
  // size, null where the picker knew it.
  files?: { count: () => number; add: (file: Picked, bytes: Uint8Array | null, computer: Computer) => Promise<void> }
}) {
  const [uploading, setUploading] = useState(false)
  const [adding, setAdding] = useState(false)
  const picking = useRef(false)
  const pickImage = async () => {
    const computer = computerOf()
    if (!computer || picking.current) return
    if (images.count() >= images.max) { Alert.alert(t('draftImagesFull', { count: images.max })); return }
    picking.current = true
    setUploading(true)
    try {
      const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], base64: true, quality: 0.8 })
      if (picked.canceled || !isCurrentPairing(computer)) return
      const asset = picked.assets[0]
      if (!asset?.base64) { Alert.alert(t('imagePickFailed')); return }
      const uploaded = await uploadImage(asset.base64, computer)
      if (!uploaded || !isCurrentPairing(computer)) return
      const { id, width, height } = uploaded
      images.add({ id, width, height, name: asset.fileName ?? t('imageName') })
    } catch {
      if (isCurrentPairing(computer)) Alert.alert(t('imagePickFailed'))
    } finally {
      picking.current = false
      setUploading(false)
    }
  }
  const pickFile = async () => {
    const computer = computerOf()
    if (!computer || !files || picking.current) return
    picking.current = true
    try {
      const picked = await DocumentPicker.getDocumentAsync({ type: '*/*', multiple: true, copyToCacheDirectory: true })
      if (picked.canceled || !isCurrentPairing(computer)) return
      const room = MAX_CHAT_FILES - files.count()
      if (room <= 0) { Alert.alert(t('draftFilesFull', { count: MAX_CHAT_FILES })); return }
      const chosen = picked.assets.slice(0, room)
      if (picked.assets.length > room) Alert.alert(t('draftFilesFull', { count: MAX_CHAT_FILES }))
      setUploading(true)
      for (const asset of chosen) {
        if (!isCurrentPairing(computer)) return
        if ((asset.size ?? 0) > MAX_ATTACHMENT_BYTES) {
          tooLarge()
          continue
        }
        // A size the picker does not know is learnt by reading, stopping past the limit.
        const bytes = asset.size ? null : await bytesWithin(new ExpoFile(asset.uri), MAX_ATTACHMENT_BYTES)
        if (!asset.size && !bytes) {
          if (isCurrentPairing(computer)) tooLarge()
          continue
        }
        if (!isCurrentPairing(computer)) return
        await files.add({ uri: asset.uri, name: asset.name, size: asset.size ?? bytes?.byteLength ?? 0 }, bytes, computer)
      }
    } catch {
      if (isCurrentPairing(computer)) Alert.alert(t('filePickFailed'))
    } finally {
      picking.current = false
      setUploading(false)
    }
  }
  const choose = (kind: string) => {
    setAdding(false)
    // The sheet is a native modal; let it finish closing before opening the system picker.
    setTimeout(() => { void (kind === 'photos' ? pickImage() : pickFile()) }, 250)
  }
  return {
    uploading,
    // Whether a system picker is open or an upload under way: sending waits.
    busy: () => picking.current,
    // Files offered: a choice of pictures or files; otherwise straight to the pictures.
    open: () => { if (files) setAdding(true); else void pickImage() },
    sheet: adding ? (
      <Sheet title={t('addAttachment')} onClose={() => setAdding(false)}>
        <ChoiceList choices={[
          { value: 'photos', label: t('photos'), detail: t('photosHint') },
          { value: 'files', label: t('files'), detail: t('filesHint') }
        ]} current={null} onPick={choose} />
      </Sheet>
    ) : null
  }
}

// What is attached so far, each with its remove, and a spinner while one is on its way.
export function AttachmentStrip({ images, files, uploading, onRemoveImage, onRemoveFile }: {
  images: readonly DraftImage[]; files: readonly { key: string; name: string; size: number }[]; uploading: boolean
  onRemoveImage: (id: string) => void; onRemoveFile: (key: string) => void
}) {
  const theme = useTheme()
  if (images.length === 0 && files.length === 0 && !uploading) return null
  return (
    <View style={styles.attachments}>
      {images.map((image) => (
        <View key={image.id}>
          <ChatImageView image={image} size={56} />
          <Pressable accessibilityLabel={t('close')} hitSlop={6} onPress={() => onRemoveImage(image.id)} style={[styles.remove, { backgroundColor: theme.text }]}>
            <X size={11} color={theme.bg} strokeWidth={3} />
          </Pressable>
        </View>
      ))}
      {files.map((file) => (
        <View key={file.key}>
          <ChatFileCard file={{ path: file.key, name: file.name, size: file.size }} width={210} />
          <Pressable accessibilityLabel={t('removeFile')} hitSlop={6} onPress={() => onRemoveFile(file.key)} style={[styles.remove, { backgroundColor: theme.text }]}>
            <X size={11} color={theme.bg} strokeWidth={3} />
          </Pressable>
        </View>
      ))}
      {uploading ? <View style={[styles.uploading, { backgroundColor: theme.raised }]}><ActivityIndicator size="small" color={theme.textMuted} /></View> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  attachments: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  remove: { position: 'absolute', top: -5, right: -5, width: 20, height: 20, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  uploading: { width: 56, height: 56, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' }
})
