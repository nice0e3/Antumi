import type { Draft } from './screens/SshScreen'

// Form drafts kept while the app runs, so opening the key manager from an SSH screen and coming
// back does not lose what was typed. Nothing is written to disk; a finished or left flow clears it.
const drafts = new Map<string, Draft>()

export const loadSshDraft = (id: string): Draft | null => drafts.get(id) ?? null
export const saveSshDraft = (id: string, draft: Draft): void => { drafts.set(id, draft) }
export const clearSshDraft = (id: string): void => { drafts.delete(id) }
