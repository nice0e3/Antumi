import { z } from 'zod'
import { TextTranslations } from './localization'

// A plugin's own settings (contributes.settings). The shape of a source's SettingField with two more
// types; kept apart so a client parsing source settings never meets a type it does not know.
export const PLUGIN_SETTING_TYPES = ['text', 'url', 'textarea', 'select', 'boolean', 'secret'] as const
const MAX_TEXT = 4096
const MAX_TEXTAREA = 32_000
const Choice = z.object({ value: z.string().max(200), label: z.string().max(200), translations: TextTranslations.optional() })
export const PluginSettingKey = z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/)
export const PluginSettingField = z.object({
  key: PluginSettingKey,
  type: z.enum(PLUGIN_SETTING_TYPES),
  label: z.string().min(1).max(200),
  translations: TextTranslations.optional(),
  placeholder: z.string().max(200).optional(),
  hint: z.string().max(1000).optional(),
  required: z.boolean(),
  default: z.union([z.string().max(MAX_TEXT), z.boolean()]).optional(),
  options: z.array(Choice).min(1).max(100).optional(),
  mono: z.boolean().optional()
}).superRefine((field, context) => {
  // A secret's value is the user's alone, so a package cannot ship one.
  if (field.default !== undefined && (field.type === 'secret' || (typeof field.default === 'boolean') !== (field.type === 'boolean') || !acceptsValue(field, field.default))) context.addIssue({ code: 'custom', path: ['default'], message: 'The default does not fit the field' })
  if ((field.type === 'select') !== (field.options !== undefined)) context.addIssue({ code: 'custom', path: ['options'], message: 'Options belong to a select, and a select needs them' })
})
export type PluginSettingField = z.infer<typeof PluginSettingField>
export const PluginSettingValue = z.union([z.string().max(MAX_TEXTAREA), z.boolean()])
export type PluginSettingValue = z.infer<typeof PluginSettingValue>

// Whether a value fits the field's type, the select's options and the url's form. Empty text fits
// any text field: whether it may be empty is required's business.
export function acceptsValue(field: PluginSettingField, value: PluginSettingValue): boolean {
  if (field.type === 'boolean') return typeof value === 'boolean'
  if (typeof value !== 'string' || value.length > (field.type === 'textarea' ? MAX_TEXTAREA : MAX_TEXT)) return false
  if (value === '') return true
  if (field.type === 'select') return field.options?.some((option) => option.value === value) ?? false
  if (field.type === 'url') {
    try { return ['http:', 'https:'].includes(new URL(value).protocol) } catch { return false }
  }
  return true
}

// The values a call sees: what the user saved over the field's default. A boolean without either is false.
export function pluginSettingValues(fields: readonly PluginSettingField[], saved: Readonly<Record<string, PluginSettingValue>>): Record<string, PluginSettingValue> {
  const values: Record<string, PluginSettingValue> = {}
  for (const field of fields) {
    if (field.type === 'secret') continue
    const value = Object.hasOwn(saved, field.key) ? saved[field.key] : field.default
    if (value !== undefined) values[field.key] = value
    else if (field.type === 'boolean') values[field.key] = false
  }
  return values
}

// The first required field left empty, by key; null when every one is filled in.
export function missingSetting(fields: readonly PluginSettingField[], values: Readonly<Record<string, PluginSettingValue>>, secrets: ReadonlySet<string>): string | null {
  const missing = fields.find((field) => field.required && field.type !== 'boolean' && (field.type === 'secret' ? !secrets.has(field.key) : !values[field.key]))
  return missing?.key ?? null
}

// plugins.settings: the fields, the values with defaults applied, and of each secret only whether it is set.
export const PluginSettingsState = z.object({
  fields: z.array(PluginSettingField),
  values: z.record(z.string(), PluginSettingValue),
  secrets: z.record(z.string(), z.boolean())
})
export type PluginSettingsState = z.infer<typeof PluginSettingsState>
// plugins.saveSettings: a key left out keeps its value; null clears it (back to the default, or a
// secret removed); a secret's string replaces it.
export const PluginSettingsChange = z.record(PluginSettingKey, PluginSettingValue.nullable())
export type PluginSettingsChange = z.infer<typeof PluginSettingsChange>
