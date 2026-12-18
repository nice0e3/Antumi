import { MAX_CHAT_IMAGES, MAX_IMAGE_NAME_LENGTH } from '@antumi/protocol'
import type { DraftImage } from './session'

// What the new sheet attaches to a conversation's first message or to a task. Pictures are stored
// on the computer as they are picked, as in a chat. A file goes into its conversation's folder on
// the computer, which exists only once the conversation is made, so it stays on the phone until
// Start; backing out leaves no conversation behind.

export type NewImage = DraftImage & { name: string }
// A file picked on the phone, read again when it is sent.
export type PickedFile = { uri: string; name: string; size: number }
export type NewKind = 'conversation' | 'task'

// One limit for both sides, a chat's, so switching sides never leaves more than one can carry.
export const NEW_IMAGE_LIMIT = MAX_CHAT_IMAGES

// A task takes pictures but no files (tasks.create): files picked for a conversation wait, unsent,
// while the task side is shown.
export function filesOffered(kind: NewKind, supportsFiles: boolean): boolean {
  return kind === 'conversation' && supportsFiles
}

export function carriedAttachments(kind: NewKind, supportsFiles: boolean, images: readonly NewImage[], files: readonly PickedFile[]): { images: NewImage[]; files: PickedFile[] } {
  return { images: images.slice(0, NEW_IMAGE_LIMIT), files: filesOffered(kind, supportsFiles) ? [...files] : [] }
}

// A task keeps each picture's name.
export function taskImageRefs(images: readonly NewImage[]): { id: string; name: string }[] {
  return images.map((image) => ({ id: image.id, name: image.name.trim().slice(0, MAX_IMAGE_NAME_LENGTH) }))
}
