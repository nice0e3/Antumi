import type { Preferences } from './preferences'

export const APPEARANCE_SECTIONS = ['colors', 'chat', 'markdown', 'terminal'] as const
export type AppearanceSection = typeof APPEARANCE_SECTIONS[number]

const SECTION_PREFERENCES = {
  colors: ['theme', 'palette', 'pluginPalette', 'backdropMode', 'backdropPreset', 'backdropScope', 'backdropOpacity', 'backdropBlur', 'backdropSurfaceOpacity', 'backdropGlassBlur', 'backdropFit'],
  chat: ['chatFontSize', 'chatLineHeight', 'chatParagraphSpacing', 'chatFont', 'chatFontFamily', 'chatCjkFontFamily', 'chatWidth', 'foldTurns'],
  markdown: ['markdownTheme'],
  terminal: ['codeFontFamily', 'codeCjkFontFamily', 'terminalFontSize', 'terminalLineHeight', 'colorPrompt']
} as const

export function changedAppearancePreferences(current: Preferences, defaults: Preferences, section: AppearanceSection) {
  return SECTION_PREFERENCES[section].filter((key) => current[key] !== defaults[key])
}

// Comparing uses a copy: the user's saved preferences never change until they reset the group.
export function withAppearanceDefaults(current: Preferences, defaults: Preferences, section: AppearanceSection): Preferences {
  const preview = { ...current }
  for (const key of SECTION_PREFERENCES[section]) Object.assign(preview, { [key]: defaults[key] })
  return preview
}
