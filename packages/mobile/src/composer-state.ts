// How the chat composer is drawn: a one-line pill while idle and empty, a box once it is in use,
// and which round button sits at its end.

export type ComposerDraft = { text: string; images: number; files: number; uploading: boolean }

export function draftEmpty(draft: ComposerDraft): boolean {
  return draft.text.trim() === '' && draft.images === 0 && draft.files === 0
}

// The box holds the attachments, the field and the option chips; the pill only the field.
export function composerShape(draft: ComposerDraft, focused: boolean): 'pill' | 'box' {
  return focused || !draftEmpty(draft) || draft.uploading ? 'box' : 'pill'
}

// Stop while a turn is under way and nothing is written; otherwise send (or queue).
export function composerAction(draft: ComposerDraft, busy: boolean): 'stop' | 'send' {
  return busy && draftEmpty(draft) ? 'stop' : 'send'
}

// How the options sheet is reached from the composer wherever the chat offers it: the pill has room
// for a button only; the box shows the stage's chips, or one naming the options while it has none.
export function optionsEntry(shape: 'pill' | 'box', chips: number, offered: boolean): 'button' | 'chips' | 'chip' | null {
  if (!offered) return null
  if (shape === 'pill') return 'button'
  return chips > 0 ? 'chips' : 'chip'
}
