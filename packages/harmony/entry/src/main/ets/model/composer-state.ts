// How the chat composer is drawn, as the Android app's composer-state.ts: a one-line capsule while
// idle and empty, a box once it is in use, and which round button sits at its end. A draft is its
// text, its pictures and files, and whether one is still going up.

export interface ComposerDraft {
  text: string
  images: number
  files: number
  uploading: boolean
}

export function draftEmpty(draft: ComposerDraft): boolean {
  return draft.text.trim() === '' && draft.images === 0 && draft.files === 0
}

// The box holds the attachments, the field and the option chips; the capsule only the field.
export function composerShape(draft: ComposerDraft, focused: boolean): string {
  return focused || !draftEmpty(draft) || draft.uploading ? 'box' : 'pill'
}

// Stop while a turn is under way and nothing is written; otherwise send (or queue).
export function composerAction(draft: ComposerDraft, busy: boolean): string {
  return busy && draftEmpty(draft) ? 'stop' : 'send'
}

// How the options sheet is reached from the composer wherever the chat offers it: the capsule has
// room for a button only; the box shows the stage's chips, or one naming the options while it has
// none. '' where the chat offers no options.
export function optionsEntry(shape: string, chips: number, offered: boolean): string {
  if (!offered) return ''
  if (shape === 'pill') return 'button'
  return chips > 0 ? 'chips' : 'chip'
}
