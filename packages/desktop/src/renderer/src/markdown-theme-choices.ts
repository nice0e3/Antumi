import { useMemo } from 'react'
import type { MarkdownThemeChoice } from './markdown-theme-packs'
import { usePluginLooks } from './plugin-looks'
import { usePreferences } from './preferences'

// The themes a reader can wear: the user's own library, then those plugins ship.
export function useMarkdownThemePacks(): readonly MarkdownThemeChoice[] {
  const own = usePreferences((state) => state.markdownThemePacks)
  const plugins = usePluginLooks((state) => state.themes)
  return useMemo(() => plugins.length > 0 ? [...own, ...plugins] : own, [own, plugins])
}
