import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { ChatItem } from '@antumi/protocol'

const Row = z.object({ plugin: z.string() })
// Every driver names a message's user item and the turn it starts after the ref it was sent with.
const USER_PREFIX = 'u:'
const TURN_PREFIX = 'turn:'

// Which plugin sent which message (table plugin_messages), by conversation and the ref it was sent
// with: what clients show on the message, and how the turn it started is known to be the plugin's
// own, so that turn's end is never delivered back to it as an event.
export class PluginOrigins {
  private readonly db: DatabaseSync
  // Until a plugin sends anything, reading chat items asks nothing here.
  private any: boolean

  constructor(file: string, private readonly now: () => number = Date.now) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.any = this.db.prepare('SELECT 1 FROM plugin_messages LIMIT 1').get() !== undefined
  }

  close(): void { this.db.close() }

  // Before the message goes, so a turn it starts at once is already known as the plugin's.
  recordMessage(plugin: string, conversationId: string, ref: string): void {
    this.db.prepare('INSERT OR REPLACE INTO plugin_messages (conversation_id, ref, plugin_id, at) VALUES (?, ?, ?, ?)').run(conversationId, ref, plugin, this.now())
    this.any = true
  }

  // Whether a plugin sent anything into the conversation.
  involves(conversationId: string): boolean {
    return this.any && this.db.prepare('SELECT 1 FROM plugin_messages WHERE conversation_id = ? LIMIT 1').get(conversationId) !== undefined
  }

  // A message that never went.
  forgetMessage(conversationId: string, ref: string): void {
    this.db.prepare('DELETE FROM plugin_messages WHERE conversation_id = ? AND ref = ?').run(conversationId, ref)
  }

  forgetConversation(conversationId: string): void {
    if (this.any) this.db.prepare('DELETE FROM plugin_messages WHERE conversation_id = ?').run(conversationId)
  }

  messagePlugin(conversationId: string, ref: string): string | null {
    if (!this.any) return null
    const row = this.db.prepare('SELECT plugin_id AS plugin FROM plugin_messages WHERE conversation_id = ? AND ref = ?').get(conversationId, ref)
    return row ? Row.parse(row).plugin : null
  }

  // The plugin whose message started the turn this turn item ends, if a plugin's did.
  turnPlugin(conversationId: string, turnItemId: string): string | null {
    return turnItemId.startsWith(TURN_PREFIX) ? this.messagePlugin(conversationId, turnItemId.slice(TURN_PREFIX.length)) : null
  }

  // The user items a plugin sent, marked with it as they go to clients.
  decorate(conversationId: string, items: ChatItem[]): ChatItem[] {
    if (!this.any || !items.some((item) => item.kind === 'user')) return items
    return items.map((item) => {
      if (item.kind !== 'user' || !item.id.startsWith(USER_PREFIX)) return item
      const plugin = this.messagePlugin(conversationId, item.id.slice(USER_PREFIX.length))
      return plugin ? { ...item, plugin } : item
    })
  }
}
