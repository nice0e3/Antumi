import type { PluginViewChanged } from '@antumi/protocol'
import { sameTarget } from './plugin-view-surfaces'

// plugins.viewChanged, passed to whatever is showing the view it names. Nothing is kept: a
// surface that is not on screen learns of the change by its own state (see plugin-view-state.ts)
// only if it was shown to hear it, and fetches when next shown regardless.
const listeners = new Set<(change: PluginViewChanged) => void>()

export function onPluginViewChanged(listener: (change: PluginViewChanged) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function emitPluginViewChanged(change: PluginViewChanged): void {
  for (const listener of [...listeners]) listener(change)
}

// Whether a change is to the view a surface shows: the plugin's, the view's, and its target's when
// the change names one (it names none when the whole view changed).
export function changesView(change: PluginViewChanged, shown: { plugin: string; view: string; target: { kind: 'task' | 'conversation'; id: string } | null }): boolean {
  return change.plugin === shown.plugin && change.view === shown.view && (!change.target || sameTarget(change.target, shown.target))
}
