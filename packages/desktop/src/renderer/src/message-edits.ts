import { create } from 'zustand'
import { chatReferencesIn, type ChatItem, type FileRewind } from '@antumi/protocol'
import { perform } from './core-store'
import { readMentionedText } from './chat-mentions'
import { identifyQuotes, parseQuotes } from './chat-quotes'
import { withoutAddedContext } from './added-context'
import { saidText } from './chat-state'
import type { ComposerDraft } from './composer-drafts'
import { forkConversation } from './components/ConversationActions'
import { askConfirm } from './confirm-dialog'
import { t } from './i18n'

// A message of the user's being edited where it is, in a chat's input: which one, and whether its
// agent can put back the files it changed since (files), with what that would change where it
// said (preview). restoreFiles: the user asked for it.
export type MessageEdit = {
  stageId: string; itemId: string; files: boolean; preview: FileRewind | null; restoreFiles: boolean
  submitting: boolean
  // Kept when switching views in this renderer. Closing it ends the edit.
  draft: { current: ComposerDraft }
}

const useEdits = create<Record<string, MessageEdit>>()(() => ({}))

export function messageEditOf(conversationId: string): MessageEdit | null {
  return useEdits.getState()[conversationId] ?? null
}

export function useMessageEdit(conversationId: string): MessageEdit | null {
  return useEdits((s) => s[conversationId] ?? null)
}

export function setRestoreFiles(conversationId: string, restoreFiles: boolean): void {
  useEdits.setState((s) => (s[conversationId] ? { [conversationId]: { ...s[conversationId], restoreFiles } } : s))
}

export function setMessageEditSubmitting(conversationId: string, submitting: boolean): void {
  useEdits.setState((s) => (s[conversationId] ? { [conversationId]: { ...s[conversationId], submitting } } : s))
}

export function endMessageEdit(conversationId: string): void {
  useEdits.setState((s) => { const { [conversationId]: _ended, ...rest } = s; return rest }, true)
}

// Where core can take the chat back to just before the message, it goes into the input to change
// and send again in its place; elsewhere the chat forks before it, the message in the new input.
export async function editMessage(conversationId: string, item: Extract<ChatItem, { kind: 'user' }>): Promise<void> {
  if (messageEditOf(conversationId)) return
  const check = await perform((rpc) => rpc.call('conversations.rewindCheck', { id: conversationId, stageId: item.stageId, itemId: item.id }))
  if (!check || messageEditOf(conversationId)) return
  if (!check.inPlace) {
    // Where the fork's agent starts on the chat as a handoff, it runs the moment it is made.
    const message = t(check.forkHandoff ? 'MessageEdit.forkHandoff' : 'MessageEdit.forkInstead', { reason: check.reason ?? '' })
    if (await askConfirm({ message, confirm: t('MessageEdit.fork') })) await forkConversation(conversationId, item)
    return
  }
  // What plugins added to it goes: core asks them afresh when the edited message is sent in its
  // place (conversations.rewind), as for any message the person sends.
  const own = withoutAddedContext(item.text, item.references)
  const { body, quotes } = parseQuotes(saidText(own.text))
  useEdits.setState({
    [conversationId]: {
      stageId: item.stageId, itemId: item.id, files: check.files, preview: check.preview, restoreFiles: false,
      submitting: false,
      draft: {
        current: {
          ...readMentionedText(body, chatReferencesIn(own.text, body, own.references)),
          images: item.images, quotes: identifyQuotes(quotes)
        }
      }
    }
  })
}
