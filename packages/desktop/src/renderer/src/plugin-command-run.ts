import { create } from 'zustand'
import type { PluginCommand, PluginCommandArgs, PluginCommandResult, PluginCommandTarget, PluginInfo } from '@antumi/protocol'
import { showError, useCore } from './core-store'
import { getLocale, t } from './i18n'
import { openWebPage } from './browser-state'
import { pluginOwnerName } from './plugin-owner-name'

export const PLUGIN_COMMANDS_FEATURE = 'plugin-commands'
export const commandKey = (pluginId: string, command: string): string => `${pluginId}/${command}`

export function commandTitle(command: PluginCommand, locale = getLocale()): string {
  return (locale === 'en' ? command.translations?.en.title : undefined) ?? command.title
}

// What a result asks of the app: a line to say, a page to open. A command that answers with
// neither still tells the user it ran.
export function commandOutcome(result: PluginCommandResult, title: string): { notice: string; open: string | null } {
  return { notice: result.notice?.trim() || t('PluginCommands.ran', { title }), open: result.open ?? null }
}

export function commandArgs(target?: PluginCommandTarget, text?: string): PluginCommandArgs | undefined {
  const typed = text?.trim()
  return target || typed ? { ...(target ? { target } : {}), ...(typed ? { text: typed } : {}) } : undefined
}

// The commands being run and the line the last one left, which one toast says wherever they started.
export const usePluginCommandRuns = create<{ running: Record<string, string>; notice: { id: number; text: string } | null }>()(() => ({ running: {}, notice: null }))
let noticeId = 0
export const dismissCommandNotice = (): void => usePluginCommandRuns.setState({ notice: null })

export type CommandRef = { pluginId: string; command: string; title: string }

// Runs a plugin command and says what came of it, in one place: its notice as a line, its link in
// the built-in browser, a refusal as the usual error. A command already running is not started twice.
// It returns what the plugin answered, for a caller that acts on more than the notice (a view's
// action fetches the view again when it says refresh); null when nothing ran.
export async function runPluginCommand(ref: CommandRef, args?: PluginCommandArgs): Promise<PluginCommandResult | null> {
  const key = commandKey(ref.pluginId, ref.command)
  if (usePluginCommandRuns.getState().running[key]) return null
  usePluginCommandRuns.setState((state) => ({ running: { ...state.running, [key]: ref.title }, notice: null }))
  const plugin = pluginOwnerName(useCore.getState().plugins, ref.pluginId)
  try {
    // Not through perform: it words a source failure as "can't connect", which would hide what the
    // plugin said.
    const rpc = useCore.getState().rpc
    if (!rpc) { showError(t('coreStore.notConnectedToAntumiCore')); return null }
    const result = await rpc.call('plugins.command', { id: ref.pluginId, command: ref.command, ...(args ? { args } : {}), locale: getLocale() }).catch((error: unknown) => {
      showError(t('PluginCommands.failed', { plugin, title: ref.title, message: error instanceof Error ? error.message : String(error) }))
      return null
    })
    if (!result) return null
    const outcome = commandOutcome(result, ref.title)
    usePluginCommandRuns.setState({ notice: { id: ++noticeId, text: outcome.notice } })
    if (outcome.open) void openWebPage(outcome.open)
    return result
  } finally {
    usePluginCommandRuns.setState((state) => {
      const { [key]: _done, ...running } = state.running
      return { running }
    })
  }
}

export const pluginCommandsOn = (): boolean => useCore.getState().rpc?.features.includes(PLUGIN_COMMANDS_FEATURE) ?? false

export type PluginCommandPlace = 'task' | 'conversation' | 'message' | 'file'
export type PluginCommandGroup = { pluginId: string; plugin: string; items: { id: string; title: string }[] }

// The commands enabled plugins list for a place, grouped by plugin, in the plugin's own order.
export function menuGroups(plugins: readonly PluginInfo[] | null, place: PluginCommandPlace, supported: boolean): PluginCommandGroup[] {
  if (!supported) return []
  return (plugins ?? []).flatMap((plugin) => {
    if (!plugin.enabled || plugin.problem) return []
    const items = (plugin.menus?.[place] ?? []).flatMap((id) => {
      const command = plugin.commands?.find((each) => each.id === id)
      return command ? [{ id, title: commandTitle(command) }] : []
    })
    return items.length > 0 ? [{ pluginId: plugin.id, plugin: pluginOwnerName(plugins, plugin.id), items }] : []
  })
}

// Every command of an enabled plugin, as the search palette lists them.
export function allCommands(plugins: readonly PluginInfo[] | null, supported: boolean): { pluginId: string; plugin: string; id: string; title: string }[] {
  if (!supported) return []
  return (plugins ?? []).flatMap((plugin) => plugin.enabled && !plugin.problem
    ? (plugin.commands ?? []).map((command) => ({ pluginId: plugin.id, plugin: pluginOwnerName(plugins, plugin.id), id: command.id, title: commandTitle(command) }))
    : [])
}
