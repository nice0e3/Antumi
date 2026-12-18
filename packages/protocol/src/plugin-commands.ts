import { z } from 'zod'
import { PluginSettingKey, PluginSettingValue } from './plugin-settings'

// What a plugin's backend does when the user asks (contributes.commands), and where menus offer it
// (contributes.menus, by command id).
export const PluginCommandId = z.string().regex(/^[a-z][a-zA-Z0-9.-]{0,63}$/)
const Title = z.string().min(1).max(64)
export const PluginCommand = z.object({ id: PluginCommandId, title: Title, translations: z.object({ en: z.object({ title: Title.optional() }) }).optional() })
export type PluginCommand = z.infer<typeof PluginCommand>
export const PLUGIN_MENU_PLACES = ['task', 'conversation', 'message', 'file'] as const
const MenuItems = z.array(PluginCommandId).max(16).refine((ids) => new Set(ids).size === ids.length)
export const PluginMenus = z.object({ task: MenuItems.optional(), conversation: MenuItems.optional(), message: MenuItems.optional(), file: MenuItems.optional() })
export type PluginMenus = z.infer<typeof PluginMenus>
// What a command's run may tell the user: a line to show, a link to open. refresh: the view whose
// action ran it is to be fetched again.
export const PluginCommandResult = z.object({
  notice: z.string().max(500).optional(),
  open: z.string().max(4096).refine((value) => {
    try { return ['http:', 'https:'].includes(new URL(value).protocol) } catch { return false }
  }).optional(),
  refresh: z.boolean().optional()
})
export type PluginCommandResult = z.infer<typeof PluginCommandResult>

// What the user acted on when they ran a command (plugins.command): ids and a path only, so a plugin
// reads the rest through the host, under its scopes. text is the words typed after a slash command.
// view: the view whose action ran it (its id, PluginViewId), with a form's values when it was submitted.
export const PLUGIN_COMMAND_TEXT_MAX = 4000
export const PluginCommandTarget = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('task'), id: z.string().min(1).max(200) }),
  z.object({ kind: z.literal('conversation'), id: z.string().min(1).max(200) }),
  z.object({ kind: z.literal('message'), id: z.string().min(1).max(200), conversationId: z.string().min(1).max(200) }),
  z.object({ kind: z.literal('file'), path: z.string().min(1).max(4096) })
])
export type PluginCommandTarget = z.infer<typeof PluginCommandTarget>
// params: the args of the action that ran it (PluginViewAction.args), as the plugin wrote them.
export const MAX_PLUGIN_COMMAND_PARAMS = 32
export const MAX_PLUGIN_COMMAND_ARGS_BYTES = 16 * 1024
export const PluginCommandParams = z.record(z.string().max(64), z.json()).refine((params) => Object.keys(params).length <= MAX_PLUGIN_COMMAND_PARAMS, { message: `At most ${MAX_PLUGIN_COMMAND_PARAMS} params` })
export const PluginCommandArgs = z.object({
  target: PluginCommandTarget.optional(), text: z.string().max(PLUGIN_COMMAND_TEXT_MAX).optional(),
  view: z.object({ id: z.string().min(1).max(32), values: z.record(PluginSettingKey, PluginSettingValue).refine((values) => Object.keys(values).length <= 32).optional() }).optional(),
  params: PluginCommandParams.optional()
}).refine((args) => new TextEncoder().encode(JSON.stringify(args)).length <= MAX_PLUGIN_COMMAND_ARGS_BYTES, { message: `Command args are at most ${MAX_PLUGIN_COMMAND_ARGS_BYTES} bytes of JSON` })
export type PluginCommandArgs = z.infer<typeof PluginCommandArgs>
