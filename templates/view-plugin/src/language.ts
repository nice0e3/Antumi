import type { PluginCallFields } from '@antumi/plugin-sdk'

// The interface language decides what a view says; the manifest's translations cover only its own names.
export const text = (context: Pick<PluginCallFields, 'locale'>, zh: string, en: string): string => context.locale === 'en' ? en : zh

// A line that would pass a node's limit keeps its end: for a path the file name matters most.
export function keepEnd(value: string, max: number): string {
  return value.length <= max ? value : `…${value.slice(value.length - (max - 1))}`
}
