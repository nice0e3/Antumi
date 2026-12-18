import { acceptsValue, type PluginSettingField, type PluginSettingValue } from '@antumi/protocol'
import { t } from './i18n'

export type FormValues = Record<string, string | boolean>

// What a form shows to begin with: what the view says the values are, else the field's default,
// else empty (a toggle off).
export function initialFormValues(fields: readonly PluginSettingField[], given: Readonly<Record<string, PluginSettingValue>> | undefined): FormValues {
  const values: FormValues = {}
  for (const field of fields) values[field.key] = given?.[field.key] ?? field.default ?? (field.type === 'boolean' ? false : '')
  return values
}

// What a field refuses, by key, before anything is sent.
export function formErrors(fields: readonly PluginSettingField[], values: Readonly<FormValues>): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const field of fields) {
    const value = values[field.key]
    if (value === undefined) continue
    if (field.type !== 'boolean' && field.required && value === '') errors[field.key] = t('PluginSettingsForm.required')
    else if (!acceptsValue(field, value)) errors[field.key] = field.type === 'url' ? t('PluginSettingsForm.invalidUrl') : t('PluginSettingsForm.invalidValue')
  }
  return errors
}
