import type { ChatImage } from './chat'

// What the new page attaches to a conversation's first message or to a task, as the Android app's
// new-attachments.ts. Pictures are stored on the computer as they are picked, as in a chat. A file
// goes into its conversation's folder on the computer, which exists only once the conversation is
// made, so it stays on the phone until Start; backing out leaves no conversation behind.

export interface NewImage extends ChatImage {
  name: string
}

// A file picked on the phone, read again when it is sent.
export interface PickedFile {
  uri: string
  name: string
  size: number
}

// One limit for both sides, a chat's (protocol's MAX_CHAT_IMAGES), so switching sides never leaves
// more than one can carry.
export const NEW_IMAGE_LIMIT = 10
// protocol's MAX_IMAGE_NAME_LENGTH, what a task keeps of a picture's name.
export const MAX_IMAGE_NAME_LENGTH = 120

// A task takes pictures but no files (tasks.create): files picked for a conversation wait, unsent,
// while the task side is shown. kind: conversation or task.
export function filesOffered(kind: string, supportsFiles: boolean): boolean {
  return kind === 'conversation' && supportsFiles
}

export interface Carried {
  images: NewImage[]
  files: PickedFile[]
}

export function carriedAttachments(kind: string, supportsFiles: boolean, images: NewImage[], files: PickedFile[]): Carried {
  return { images: images.slice(0, NEW_IMAGE_LIMIT), files: filesOffered(kind, supportsFiles) ? files.slice() : [] }
}

// A task keeps each picture's name.
export interface TaskImageRef {
  id: string
  name: string
}

export function taskImageRefs(images: NewImage[]): TaskImageRef[] {
  return images.map((image: NewImage) => ({ id: image.id, name: image.name.trim().slice(0, MAX_IMAGE_NAME_LENGTH) }))
}

// How many more pictures fit, for the picker.
export function imageRoom(images: NewImage[], uploading: number): number {
  return Math.max(0, NEW_IMAGE_LIMIT - images.length - uploading)
}
