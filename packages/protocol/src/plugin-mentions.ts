import { z } from 'zod'

// A source of `@` references in the composer (docs/PLUGIN-SYSTEM-PLAN.md, 界面 → 位置): the user
// searches it as they type and picks an item, whose text the client then attaches as it attaches
// pasted text (ChatReferenceTarget's pasted.origin says where it came from).
export const PluginMentionSourceId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)
export const PluginMentionSource = z.object({
  id: PluginMentionSourceId,
  label: z.string().min(1).max(64),
  translations: z.object({ en: z.object({ label: z.string().min(1).max(64).optional() }) }).optional()
})
export type PluginMentionSource = z.infer<typeof PluginMentionSource>
export const MAX_PLUGIN_MENTION_SOURCES = 4
export const MAX_PLUGIN_MENTION_ITEMS = 20

const WebUrl = z.string().max(2048).url().refine((value) => /^https?:\/\//i.test(value), { message: 'An item link must be http or https' })
export const PluginMentionItemId = z.string().min(1).max(200)
export const PluginMentionItem = z.object({ id: PluginMentionItemId, title: z.string().min(1).max(120), subtitle: z.string().max(240).optional() })
export type PluginMentionItem = z.infer<typeof PluginMentionItem>
export const PluginMentionResults = z.object({ items: z.array(PluginMentionItem).max(MAX_PLUGIN_MENTION_ITEMS) })
export type PluginMentionResults = z.infer<typeof PluginMentionResults>
// What an item stands for in the message.
export const PLUGIN_MENTION_TEXT_LIMIT = 8000
export const PluginMentionResolved = z.object({ title: z.string().min(1).max(120), text: z.string().max(PLUGIN_MENTION_TEXT_LIMIT), url: WebUrl.optional() })
export type PluginMentionResolved = z.infer<typeof PluginMentionResolved>

// conversationId: the conversation being written in, as an id the plugin may read through the host.
const MentionFields = { source: PluginMentionSourceId, conversationId: z.string().min(1).max(200).optional() }
export const PluginMentionRequest = z.discriminatedUnion('action', [
  z.object({ ...MentionFields, action: z.literal('search'), query: z.string().max(200) }),
  z.object({ ...MentionFields, action: z.literal('resolve'), item: PluginMentionItemId })
])
export type PluginMentionRequest = z.infer<typeof PluginMentionRequest>
// What one of the two answers, by action: a search its items, a resolve the item's text.
export const PluginMentionAnswer = z.union([PluginMentionResults, PluginMentionResolved])
export type PluginMentionAnswer = z.infer<typeof PluginMentionAnswer>
