import { PLUGIN_VIEW_ICONS, PLUGIN_VIEW_TONES, type PluginViewIcon, type PluginViewTone } from '@antumi/protocol'

// A tone or an icon this app does not know (a newer core's) reads as the plain one, never as a
// failure: the view is still drawn.
export function viewTone(value: unknown): PluginViewTone {
  return PLUGIN_VIEW_TONES.find((tone) => tone === value) ?? 'neutral'
}

export function viewIcon(value: unknown): PluginViewIcon | null {
  return PLUGIN_VIEW_ICONS.find((icon) => icon === value) ?? null
}
