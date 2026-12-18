import { t } from '../i18n'
import { useId, type KeyboardEvent, type ReactNode } from 'react'
import { RotateLeftIcon } from './icons'

export function SettingsRow({
  label,
  description,
  control
}: {
  label: ReactNode
  description?: ReactNode
  control: (labelId: string) => ReactNode
}) {
  const labelId = useId()
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <div id={labelId} className="settings-row-label">
          {label}
        </div>
        {description && <p className="settings-row-description">{description}</p>}
      </div>
      <div className="settings-row-control">{control(labelId)}</div>
    </div>
  )
}

// A card of rows, for a section that splits its settings by what they shape; untitled where the
// card heads itself.
export function SettingsGroup({ title, icon, children }: { title?: string; icon?: ReactNode; children: ReactNode }) {
  const titleId = useId()
  return (
    <section className="settings-subsection" aria-labelledby={title ? titleId : undefined}>
      {title && <h3 id={titleId} className="settings-subsection-title">{icon}{title}</h3>}
      <div className="settings-card">{children}</div>
    </section>
  )
}

export function Segmented<T extends string>({
  labelId,
  value,
  options,
  onChange,
  disabled = false
}: {
  labelId: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
  disabled?: boolean
}) {
  const selected = options.findIndex((option) => option.value === value)

  function moveSelection(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (disabled) return
    let next: number
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowUp':
        next = (index + options.length - 1) % options.length
        break
      case 'ArrowRight':
      case 'ArrowDown':
        next = (index + 1) % options.length
        break
      default:
        return
    }
    event.preventDefault()
    const option = options[next]
    const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button[role="radio"]')
    buttons?.[next]?.focus()
    if (option && next !== selected) onChange(option.value)
  }

  return (
    <div className="segmented" role="radiogroup" aria-labelledby={labelId} aria-disabled={disabled || undefined}>
      {options.map((option, index) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          tabIndex={index === Math.max(0, selected) ? 0 : -1}
          disabled={disabled}
          onKeyDown={(event) => moveSelection(event, index)}
          onClick={() => { if (!disabled) onChange(option.value) }}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export function Toggle({
  labelId,
  checked,
  onChange,
  disabled = false,
  title
}: {
  labelId: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  title?: string
}) {
  return (
    <label className="switch" title={title}>
      <input
        type="checkbox"
        role="switch"
        aria-labelledby={labelId}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="switch-track" aria-hidden="true" />
    </label>
  )
}

export function Stepper({
  labelId,
  value,
  min,
  max,
  unit,
  step = 1,
  onChange
}: {
  labelId: string
  value: number
  min: number
  max: number
  unit: string
  step?: number
  onChange: (value: number) => void
}) {
  return (
    <div className="stepper" role="group" aria-labelledby={labelId}>
      <button type="button" aria-label={t('SettingsControls.decrease')} disabled={value <= min} onClick={() => onChange(Math.max(min, Number((value - step).toFixed(2))))}>
        −
      </button>
      <output aria-live="polite">
        {value} {unit}
      </output>
      <button type="button" aria-label={t('SettingsControls.increase')} disabled={value >= max} onClick={() => onChange(Math.min(max, Number((value + step).toFixed(2))))}>
        +
      </button>
    </div>
  )
}

// A control with a way back to its default beside it, shown once it is off the default; its room is
// kept meanwhile, so the control does not shift as it comes and goes.
export function Resettable({ changed, label, onReset, children }: { changed: boolean; label: string; onReset: () => void; children: ReactNode }) {
  return (
    <span className="settings-resettable">
      <button
        type="button"
        className="icon-button settings-reset"
        aria-label={t('SettingsControls.resetToDefault', { label: label })}
        data-tooltip={t('SettingsControls.resetToDefault_1523')}
        hidden={!changed}
        onClick={onReset}
      >
        <RotateLeftIcon />
      </button>
      {children}
    </span>
  )
}
