import type { PluginSettingField } from '@antumi/protocol'
import { getLocale } from '../i18n'
import { localizedField } from '../plugin-settings-form'
import { Toggle } from './SettingsControls'

// One field a plugin declares, as the settings dialog and a view's form both draw it: its label,
// the control its type calls for, its hint and what is wrong with its value. A secret is not one of
// these: it never comes back to be shown, and only the settings dialog has any.
export function PluginFieldRow({ field, value, error, disabled, idPrefix, onChange }: {
  field: PluginSettingField
  value: string | boolean | undefined
  error?: string
  disabled?: boolean
  idPrefix: string
  onChange: (value: string | boolean) => void
}) {
  const own = localizedField(field, getLocale())
  const id = `${idPrefix}-${field.key}`
  const described = `${id}-hint`
  const common = { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': described, disabled }
  if (field.type === 'boolean') {
    return <div className="settings-field plugin-setting-toggle">
      <div className="plugin-setting-toggle-text">
        <span id={`${id}-label`} className="settings-field-label">{own.label}</span>
        {own.hint && <p id={described} className="settings-field-hint">{own.hint}</p>}
      </div>
      <Toggle labelId={`${id}-label`} checked={value === true} disabled={disabled} onChange={onChange} />
    </div>
  }
  const text = String(value ?? '')
  const className = own.mono ? 'input mono' : 'input'
  let input
  if (field.type === 'textarea') {
    input = <textarea {...common} className={`${className} settings-textarea`} rows={4} value={text} placeholder={own.placeholder} spellCheck={false} onChange={(event) => onChange(event.target.value)} />
  } else if (field.type === 'select') {
    input = <select {...common} className="input" value={text} onChange={(event) => onChange(event.target.value)}>
      {!field.required && <option value="" />}
      {text !== '' && !own.options?.some((option) => option.value === text) && <option value={text}>{text}</option>}
      {own.options?.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  } else {
    input = <input {...common} className={className} type={field.type === 'url' ? 'url' : 'text'} value={text} placeholder={own.placeholder} autoComplete="off" spellCheck={false} onChange={(event) => onChange(event.target.value)} />
  }
  return <div className="settings-field">
    <label className="settings-field-label" htmlFor={id}>{own.label}{field.required && <span className="plugin-setting-required" aria-hidden="true"> *</span>}</label>
    {input}
    {own.hint && <p id={described} className="settings-field-hint">{own.hint}</p>}
    {error && <p className="settings-field-hint plugin-setting-error" role="alert">{error}</p>}
  </div>
}
