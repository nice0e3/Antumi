import { z } from 'zod'
import type { ChatCommand } from './chat'

// The command a message names, when it starts with one: `/name rest`.
export function commandOf(text: string): { name: string; args: string } | null {
  const match = /^\/([^\s/][^\s]*)(?:\s+([\s\S]*))?$/.exec(text.trim())
  return match?.[1] ? { name: match[1], args: (match[2] ?? '').trim() } : null
}

export function commandMatches(command: Pick<ChatCommand, 'name' | 'argumentMode'>, input: { name: string; args: string }): boolean {
  if (command.name !== input.name) return false
  if (command.argumentMode === 'none') return input.args === ''
  if (command.argumentMode === 'single') return !/\s/.test(input.args)
  return true
}

export const MAX_CHAT_COMMANDS = 200
// Pinned commands sit above the composer, where more than a few crowd its header.
export const MAX_PINNED_CHAT_COMMANDS = 3
// What a command's prompt stands in for: whatever the user typed after its name.
export const CHAT_COMMAND_ARGUMENTS = '$ARGUMENTS'

// A prompt the user keeps under a slash command of their own. The composer expands it into the
// message being written, for any agent: Antumi's commands never reach the agent as commands.
export const ChatCommandFields = z.object({
  name: z.string().trim().min(1).max(40).regex(/^[a-z0-9][a-z0-9_:-]*$/i),
  description: z.string().trim().max(200),
  prompt: z.string().trim().min(1).max(20_000),
  // Offered only in conversations on this folder; null, in every conversation.
  projectPath: z.string().min(1).nullable()
})
export const SavedChatCommand = ChatCommandFields.extend({
  id: z.string().uuid(),
  createdAt: z.number(),
  // When it was pinned above the composer, which orders the pinned ones; null or absent, not pinned.
  pinnedAt: z.number().nullable().optional(),
  // The plugin this command came from, which keeps it read-only for the user; null or absent, the user's own.
  pluginId: z.string().max(200).nullable().optional(),
  // Feature plugin-commands: the plugin command this one runs instead of expanding its prompt (which
  // then holds the description, for a client that does not know run).
  run: z.string().max(64).optional()
})
export type SavedChatCommand = z.infer<typeof SavedChatCommand>
