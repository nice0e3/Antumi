import { z } from 'zod'
import { PluginCommandId, PluginCommandParams } from './plugin-commands'
import { pluginWriteResult } from './plugin-host-records'
import { PluginSettingField, PluginSettingKey, PluginSettingValue } from './plugin-settings'

// Where a plugin shows something of its own beside Antumi's (docs/PLUGIN-SYSTEM-PLAN.md, 界面):
// contributes.views. A panel follows the task or conversation the user is looking at; an overview
// card has no target. A declarative view is a tree the backend's view method returns and every
// client draws with its own components; a frame view is the plugin's own HTML, framed as a page is.
// Views and pages share one namespace of ids: a frame view's files and calls go through
// plugins.pageFiles and plugins.pageCall with its id where a page's goes.
export const PluginViewId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)
export const PLUGIN_VIEW_SLOTS = ['panel', 'overview'] as const
export const PLUGIN_VIEW_RENDERS = ['declarative', 'frame'] as const
const DeclaredTitle = z.string().min(1).max(64)
export const PluginViewDeclaration = z.object({
  id: PluginViewId,
  slot: z.enum(PLUGIN_VIEW_SLOTS),
  title: DeclaredTitle,
  translations: z.object({ en: z.object({ title: DeclaredTitle.optional() }) }).optional(),
  render: z.enum(PLUGIN_VIEW_RENDERS),
  // A frame's HTML, in a directory of its own inside the package (as a page's entry).
  entry: z.string().min(1).max(240).optional()
}).superRefine((view, context) => {
  if ((view.render === 'frame') !== (view.entry !== undefined)) context.addIssue({ code: 'custom', path: ['entry'], message: 'A frame view needs an entry, and a declarative view has none' })
})
export type PluginViewDeclaration = z.infer<typeof PluginViewDeclaration>
export const MAX_PLUGIN_VIEWS = 8

// What a view, a badge or a view call is about: ids only, read through the host under the plugin's scopes.
export const PluginViewTarget = z.object({ kind: z.enum(['task', 'conversation']), id: z.string().min(1).max(200) })
export type PluginViewTarget = z.infer<typeof PluginViewTarget>

export const PLUGIN_VIEW_TONES = ['neutral', 'success', 'warning', 'danger'] as const
export type PluginViewTone = (typeof PLUGIN_VIEW_TONES)[number]
// The pictures a list item may carry: names of Antumi's own icons, never plugin-supplied markup.
export const PLUGIN_VIEW_ICONS = ['check', 'cross', 'warning', 'info', 'clock', 'play', 'pause', 'branch', 'commit', 'pull-request', 'issue', 'bug', 'file', 'folder', 'link', 'person', 'star', 'tag'] as const
export type PluginViewIcon = (typeof PLUGIN_VIEW_ICONS)[number]

export const PLUGIN_VIEW_LIMITS = {
  nodes: 200,
  depth: 4,
  bytes: 64 * 1024,
  listItems: 100,
  title: 120,
  text: 240,
  markdown: 16_000,
  series: 8,
  points: 200,
  actions: 8,
  fields: 32
} as const
// A chat card is a small view: it sits among the messages. It has no forms (a form's values go
// to its command with the id of a declared view, which a card has none of); its buttons carry
// their params and the conversation as target.
export const PLUGIN_CARD_LIMITS: { nodes: number; bytes: number; forms: false } = { nodes: 40, bytes: 16 * 1024, forms: false }
export const MAX_PLUGIN_CARD_FALLBACK = 500

type Json = z.output<ReturnType<typeof z.json>>
export type PluginViewAction = { label: string; command: string; args?: Record<string, Json>; tone?: PluginViewTone; confirm?: string }
export type PluginViewListItem = { title: string; subtitle?: string; badge?: { text: string; tone: PluginViewTone }; icon?: PluginViewIcon; actions?: PluginViewAction[] }
type Leaf =
  | { type: 'list'; items: PluginViewListItem[]; empty?: string }
  | { type: 'detail'; markdown: string }
  | { type: 'stat'; label: string; value: string; tone?: PluginViewTone }
  | { type: 'form'; fields: PluginSettingField[]; submit: PluginViewAction; values?: Record<string, string | boolean> }
  | { type: 'actions'; actions: PluginViewAction[] }
  // value: done from 0 to 1, or null while it cannot say.
  | { type: 'progress'; label?: string; value: number | null }
  | { type: 'chart'; kind: 'line' | 'bar'; series: { label: string; points: { x: string; y: number }[] }[] }
export type PluginViewNode = Leaf | { type: 'section'; title?: string; children: PluginViewNode[] }
export type PluginView = { title?: string; children: PluginViewNode[] }
// What a client draws: what core validated, where a node of a type this client does not know (a
// newer core's) stands as unsupported. A client renders that as a placeholder and the rest as
// usual, so a newer node type never costs an older client the whole view.
export type PluginViewShownNode = Leaf | { type: 'section'; title?: string; children: PluginViewShownNode[] } | { type: 'unsupported' }
export type PluginViewShown = { title?: string; children: PluginViewShownNode[] }

const { title: TITLE, text: TEXT } = PLUGIN_VIEW_LIMITS
const Title = z.string().max(TITLE)
const Text = z.string().max(TEXT)
// Strict for what a plugin returns; on the wire to clients a tone or an icon a newer core adds
// reads as none rather than refusing the view.
const tone = (lenient: boolean) => lenient ? z.enum(PLUGIN_VIEW_TONES).catch('neutral') : z.enum(PLUGIN_VIEW_TONES)
const icon = (lenient: boolean) => lenient ? z.enum(PLUGIN_VIEW_ICONS).optional().catch(undefined) : z.enum(PLUGIN_VIEW_ICONS).optional()
const action = (lenient: boolean) => z.object({
  label: Title.min(1), command: PluginCommandId, args: PluginCommandParams.optional(),
  tone: tone(lenient).optional(), confirm: Text.optional()
})
// A form's fields are a plugin setting's, less secrets: what is typed in goes to the plugin's
// command with the form's values, and a secret has no business in a view.
const FormField = PluginSettingField.refine((field) => field.type !== 'secret', { message: 'A form has no secret fields' })
const leaves = (lenient: boolean) => {
  const Action = action(lenient)
  const Actions = z.array(Action).max(PLUGIN_VIEW_LIMITS.actions)
  return [
    z.object({
      type: z.literal('list'),
      items: z.array(z.object({ title: Title.min(1), subtitle: Text.optional(), badge: z.object({ text: z.string().min(1).max(24), tone: tone(lenient) }).optional(), icon: icon(lenient), actions: Actions.optional() })).max(PLUGIN_VIEW_LIMITS.listItems),
      empty: Text.optional()
    }),
    z.object({ type: z.literal('detail'), markdown: z.string().max(PLUGIN_VIEW_LIMITS.markdown) }),
    z.object({ type: z.literal('stat'), label: Title.min(1), value: Title, tone: tone(lenient).optional() }),
    z.object({
      type: z.literal('form'),
      fields: z.array(FormField).min(1).max(PLUGIN_VIEW_LIMITS.fields).refine((fields) => new Set(fields.map((field) => field.key)).size === fields.length, { message: 'Form fields need distinct keys' }),
      submit: Action,
      values: z.record(PluginSettingKey, PluginSettingValue).optional()
    }),
    z.object({ type: z.literal('actions'), actions: Actions.min(1) }),
    z.object({ type: z.literal('progress'), label: Title.optional(), value: z.number().min(0).max(1).nullable() }),
    z.object({
      type: z.literal('chart'), kind: z.enum(['line', 'bar']),
      series: z.array(z.object({ label: Title, points: z.array(z.object({ x: z.string().max(40), y: z.number().finite() })).max(PLUGIN_VIEW_LIMITS.points) })).min(1).max(PLUGIN_VIEW_LIMITS.series)
    })
  ] as const
}
const section = <T extends z.ZodType>(children: T) => z.object({ type: z.literal('section'), title: Title.optional(), children })

const StrictNode: z.ZodType<PluginViewNode> = z.lazy(() => z.discriminatedUnion('type', [section(z.array(StrictNode)), ...leaves(false)]))
const UNSUPPORTED = { type: 'unsupported' as const }
const ShownChildren: z.ZodType<PluginViewShownNode[]> = z.lazy(() => z.array(z.unknown()).transform((nodes) => nodes.map((node) => {
  const parsed = ShownNode.safeParse(node)
  return parsed.success ? parsed.data : UNSUPPORTED
})))
const ShownNode: z.ZodType<PluginViewShownNode> = z.lazy(() => z.discriminatedUnion('type', [section(ShownChildren), ...leaves(true)]))

type Limits = { nodes: number; bytes: number; forms?: false }
// What is wrong with a tree past its shape: too many nodes, too deep, too large as JSON, a form
// where limits allow none, or an action naming a command the plugin does not declare (commands,
// where known). Null when nothing is.
export function pluginViewProblem(view: PluginView, limits: Limits = PLUGIN_VIEW_LIMITS, commands?: ReadonlySet<string>): string | null {
  let nodes = 0
  let problem: string | null = null
  const visit = (children: readonly PluginViewNode[], depth: number) => {
    for (const node of children) {
      if (problem) return
      nodes += 1
      if (nodes > limits.nodes) { problem = `A view has at most ${limits.nodes} nodes`; return }
      if (depth > PLUGIN_VIEW_LIMITS.depth) { problem = `A view nests at most ${PLUGIN_VIEW_LIMITS.depth} deep`; return }
      if (node.type === 'form' && limits.forms === false) { problem = 'A chat card cannot hold a form: a form submits through a declared view, and a card has none. Use buttons (actions) with params instead'; return }
      if (node.type === 'section') visit(node.children, depth + 1)
      const named = node.type === 'list' ? node.items.flatMap((item) => item.actions ?? []) : node.type === 'actions' ? node.actions : node.type === 'form' ? [node.submit] : []
      const unknown = commands && named.find((each) => !commands.has(each.command))
      if (unknown) problem = `An action runs undeclared command ${unknown.command}`
    }
  }
  visit(view.children, 1)
  if (problem) return problem
  return new TextEncoder().encode(JSON.stringify(view)).length > limits.bytes ? `A view is at most ${limits.bytes} bytes of JSON` : null
}

const viewSchema = (limits: Limits) => z.object({ title: Title.optional(), children: z.array(StrictNode).max(limits.nodes) }).superRefine((view, context) => {
  const problem = pluginViewProblem(view, limits)
  if (problem) context.addIssue({ code: 'custom', message: problem })
})
// What a plugin's view method returns, as core checks it: a type this build does not know fails
// the whole tree, so clients only ever receive trees core validated.
export const PluginView: z.ZodType<PluginView> = viewSchema(PLUGIN_VIEW_LIMITS)
export const PluginCardView: z.ZodType<PluginView> = viewSchema(PLUGIN_CARD_LIMITS)
// What clients parse it as (plugins.view, a chat card): see PluginViewShown.
export const PluginViewShown: z.ZodType<PluginViewShown> = z.object({ title: z.string().optional(), children: ShownChildren })

// A badge a plugin put on a task or conversation (ui.setBadge): one per plugin and target.
export const MAX_PLUGIN_BADGE_TEXT = 24
export const MAX_PLUGIN_BADGES = 500
export const PluginBadge = z.object({
  plugin: z.string().max(120),
  target: PluginViewTarget,
  text: z.string().max(MAX_PLUGIN_BADGE_TEXT),
  tone: z.enum(PLUGIN_VIEW_TONES).catch('neutral'),
  at: z.number()
})
export type PluginBadge = z.infer<typeof PluginBadge>
// plugins.badgesChanged: what was set or replaced, and what went, never the whole set.
export const PluginBadgesChange = z.object({
  set: z.array(PluginBadge),
  cleared: z.array(z.object({ plugin: z.string().max(120), target: PluginViewTarget }))
})
export type PluginBadgesChange = z.infer<typeof PluginBadgesChange>
// plugins.viewChanged: the plugin said the view changed (ui.refresh); a client showing it fetches it again.
export const PluginViewChanged = z.object({ plugin: z.string().max(120), view: PluginViewId, target: PluginViewTarget.optional() })
export type PluginViewChanged = z.infer<typeof PluginViewChanged>

// The host methods views bring (docs/PLUGIN-SYSTEM-PLAN.md, 宿主 API), spread into pluginHostMethods.
export const pluginViewHostMethods = {
  // The view changed; coalesced to one notification per view and target in a call.
  'ui.refresh': { params: z.object({ view: PluginViewId, target: PluginViewTarget.optional() }), result: z.object({}), scope: null },
  // On a task or conversation the plugin can read; replaces its badge there.
  'ui.setBadge': { params: z.object({ target: PluginViewTarget, text: z.string().trim().min(1).max(MAX_PLUGIN_BADGE_TEXT), tone: z.enum(PLUGIN_VIEW_TONES) }), result: z.object({}), scope: null },
  'ui.clearBadge': { params: z.object({ target: PluginViewTarget }), result: z.object({ cleared: z.boolean() }), scope: null },
  // A card shown to the user in the conversation, never to its agent; fallback says the same in
  // words for a client that draws no cards. Counts as a message against the hourly limit.
  'chat.card': {
    params: z.object({ conversationId: z.string().min(1).max(200), view: PluginCardView, fallback: z.string().trim().min(1).max(MAX_PLUGIN_CARD_FALLBACK) }),
    result: pluginWriteResult({ id: z.string().max(200) }),
    scope: 'conversations:send'
  }
} as const
