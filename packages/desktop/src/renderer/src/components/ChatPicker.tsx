import { t } from '../i18n'
import type { ChatModel } from '@antumi/protocol'
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ContextMenu, type MenuPoint } from './ContextMenu'
import { CheckIcon, ChevronDownIcon, PencilIcon, RefreshIcon, TrashIcon } from './icons'

// `icon`: a mark before the label, in the menu and on the button, as an agent's. `section`: the
// heading it is listed under, as an agent's group; options of one section come together. `leading`,
// `outlined` and the row actions let one row stand apart: a mark of its own, a dashed box, a pencil
// or a bin beside it.
export type PickerOption = { value: string; label: string; description?: string | null; suffix?: string; disabled?: boolean; icon?: ReactNode; section?: string; leading?: ReactNode; outlined?: boolean; edit?: { label: string; onSelect: () => void }; delete?: { label: string; onSelect: () => void } }
export type PickerSize = 'large' | 'field'

type SearchablePickerOption = Pick<PickerOption, 'value' | 'label' | 'description' | 'suffix'>

// Multi-term match across label, raw id, description and metadata (e.g. "gpt mini" or "deepseek/v3").
export function matchesPickerSearch(option: SearchablePickerOption, query: string): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return true
  const haystack = [option.label, option.value, option.description, option.suffix].filter(Boolean).join(' ').toLowerCase()
  return tokens.every((token) => haystack.includes(token))
}

// Filter and rank matches so exact name/ID matches surface above wrapper entries such as
// "自动（GPT-5 Mini）", keeping list order and Enter selection aligned while preserving original order per tier.
export function filterPickerOptions<T extends SearchablePickerOption>(options: readonly T[], query: string): T[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return [...options]
  const needle = tokens.join(' ')
  const first = tokens[0] ?? ''
  const matched: Array<{ option: T; rank: number }> = []
  for (const option of options) {
    const label = option.label.trim().toLowerCase().replace(/\s+/g, ' ')
    const value = option.value.trim().toLowerCase()
    const shortId = value.includes('/') ? value.slice(value.lastIndexOf('/') + 1) : value
    const haystack = [label, value, option.description?.toLowerCase(), option.suffix?.toLowerCase()].filter(Boolean).join(' ')
    if (!tokens.every((token) => haystack.includes(token))) continue
    const primary = `${label} ${value}`
    const explicit = value !== ''
    const primaryMatchesAll = tokens.every((token) => primary.includes(token))
    const rank = label === needle || (explicit && (value === needle || shortId === needle))
      ? 0
      : primaryMatchesAll && (
        label.startsWith(needle)
        || label.startsWith(first)
        || (explicit && (value.startsWith(needle) || value.startsWith(first) || shortId.startsWith(needle) || shortId.startsWith(first)))
      )
        ? 1
        : primaryMatchesAll
          ? (explicit ? 2 : 3)
          : 4
    matched.push({ option, rank })
  }
  return matched.sort((a, b) => a.rank - b.rank).map((entry) => entry.option)
}

export function shouldSubmitPickerSearch(event: { key: string; isComposing?: boolean; keyCode?: number }): boolean {
  return event.key === 'Enter' && !event.isComposing && event.keyCode !== 229
}

// Matches of a list under section headings stay under them, the sections in the list's order and
// the ranking kept within each: ranked across sections, a heading would come up more than once.
export function keepPickerSections<T extends Pick<PickerOption, 'section'>>(matches: readonly T[], options: readonly T[]): T[] {
  if (!options.some((option) => option.section)) return [...matches]
  const order = [...new Set(options.map((option) => option.section))]
  return [...matches].sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section))
}

// Enter in an empty search box must not blindly switch away from the current selection.
export function firstMatchingOption<T extends Pick<PickerOption, 'disabled'>>(options: readonly T[], query: string): T | undefined {
  if (!query.trim()) return undefined
  return options.find((option) => !option.disabled)
}

// What a model takes and what it costs, where its agent tells: "1M · 0.12x".
export function modelMeta(model: Pick<ChatModel, 'contextWindow' | 'costRate'>): string | undefined {
  const window = model.contextWindow ? model.contextWindow >= 1_000_000 ? `${Math.round(model.contextWindow / 1_000_000)}M` : `${Math.round(model.contextWindow / 1000)}K` : null
  const parts = [window, model.costRate].filter(Boolean)
  return parts.length ? parts.join(' · ') : undefined
}

// A choice in the composer's toolbar: its value as a small button as wide as its words, and a menu
// above it. A native select is as wide as its longest option, which left most values far from their
// arrow.
export function PickerShell({ id, label, spoken, tone, disabled, title, align, placement = 'above', size, iconOnly = false, lead, menuWidth, value, onClose, children }: {
  id?: string
  label: string
  // The button's name for a screen reader, which cannot see the value's colour or suffix.
  spoken: string
  tone?: string
  disabled: boolean
  title?: string
  align: 'start' | 'end'
  // Above in the composer, where below is the rest of it; below for one at the top of a panel.
  placement?: 'above' | 'below'
  // Large: as tall as a button, for a row of buttons rather than the composer's toolbar. Field: as
  // large, and as wide as its form, for a labelled field in a dialog or editor.
  size?: PickerSize
  // A toolbar button showing only the value's icon, named by its tooltip.
  iconOnly?: boolean
  // A mark for what the picker sets, before its value: a bolt for speed, a brain for the model.
  lead?: ReactNode
  // A field's menu is as wide as the field, or this when it needs more room, as one with columns.
  menuWidth?: number
  value: ReactNode
  onClose?: () => void
  children: (close: () => void) => ReactNode
}) {
  const button = useRef<HTMLButtonElement>(null)
  const [at, setAt] = useState<MenuPoint | null>(null)
  // Switching to fast plays the light once; a picker that mounts already fast stays still. Set on
  // the element rather than in state, so it costs no render and no extra hook.
  const lastTone = useRef(tone)
  useEffect(() => {
    const switchedOn = tone === 'fast' && lastTone.current !== 'fast'
    lastTone.current = tone
    const element = button.current
    if (!switchedOn || !element) return
    element.dataset.flash = ''
    const done = setTimeout(() => { delete element.dataset.flash }, 1200)
    return () => {
      clearTimeout(done)
      delete element.dataset.flash
    }
  }, [tone])
  const dismiss = useCallback(() => {
    setAt(null)
    onClose?.()
  }, [onClose])
  // Selecting an item unmounts the focused menu; return focus to the trigger so keyboard flow stays intact.
  const closeAfterSelect = useCallback(() => {
    dismiss()
    button.current?.focus()
  }, [dismiss])
  const open = () => {
    const box = button.current?.getBoundingClientRect()
    if (box) setAt({ x: align === 'end' ? box.right : box.left, y: placement === 'above' ? box.top : box.bottom + 4 })
  }
  return (
    <>
      <button
        id={id}
        ref={button}
        type="button"
        className={iconOnly ? 'tool-button' : 'chat-picker'}
        data-tone={tone}
        data-size={size}
        data-tooltip={iconOnly && !at ? spoken : undefined}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        aria-label={spoken}
        title={title}
        disabled={disabled}
        onClick={() => (at ? dismiss() : open())}
      >
        {iconOnly ? value : <>{lead && <span className="chat-picker-icon chat-picker-lead-icon" aria-hidden="true">{lead}</span>}<span className="chat-picker-value">{value}</span><ChevronDownIcon /></>}
      </button>
      {at && (
        <ContextMenu at={at} align={align} above={placement === 'above'} trigger={button.current} width={size === 'field' ? Math.max(button.current?.getBoundingClientRect().width ?? 0, menuWidth ?? 0) : undefined} label={label} onClose={dismiss}>
          {children(closeAfterSelect)}
        </ContextMenu>
      )}
    </>
  )
}

// With `checkAtStart`, every option keeps a lead slot: a check, tinted for the chosen one, or
// `leading` for a row that is an action of its own. Labels line up either way.
export function PickerItem({ option, checked, onSelect, onAction, checkAtStart = false }: { option: PickerOption; checked: boolean; onSelect: () => void; onAction?: () => void; checkAtStart?: boolean }) {
  const item = (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      className={`menu-item chat-picker-item${option.outlined ? ' chat-picker-item-outlined' : ''}`}
      disabled={option.disabled}
      onClick={onSelect}
    >
      {checkAtStart && <span className="chat-picker-lead">{option.leading ?? <CheckIcon />}</span>}
      {option.icon && <span className="chat-picker-icon" aria-hidden="true">{option.icon}</span>}
      <span className="chat-picker-item-text">
        <span className="chat-picker-item-line">
          <span className="chat-picker-item-label" title={option.label}>{option.label}</span>
          {option.suffix && <span className="chat-picker-item-suffix">{option.suffix}</span>}
        </span>
        {option.description && <span className="chat-picker-item-description" title={option.description}>{option.description}</span>}
      </span>
      {!checkAtStart && checked && <span className="menu-check"><CheckIcon /></span>}
    </button>
  )
  // Beside the choice rather than inside it, so the pencil renames and the bin removes the server
  // instead of connecting to it.
  if (!option.edit && !option.delete) return item
  return (
    <div className="menu-row chat-picker-row">
      {item}
      {option.edit && (
        <button type="button" className="icon-button chat-picker-edit" aria-label={option.edit.label} title={option.edit.label} onClick={() => { option.edit?.onSelect(); onAction?.() }}>
          <PencilIcon />
        </button>
      )}
      {option.delete && (
        <button type="button" className="icon-button chat-picker-delete" aria-label={option.delete.label} title={option.delete.label} onClick={() => { option.delete?.onSelect(); onAction?.() }}>
          <TrashIcon />
        </button>
      )}
    </div>
  )
}

// One setting: its options listed with what each means, the current one checked.
export function ChatPicker({ id, label, value, placeholder, options, onChange, disabled = false, title, tone, align = 'start', placement, size, iconOnly = false, lead, buttonIcon, search, checkAtStart = false, footer }: {
  id?: string
  lead?: ReactNode
  label: string
  value: string | null
  placeholder: string
  options: readonly PickerOption[]
  onChange: (value: string) => void
  disabled?: boolean
  title?: string
  // Colours the value, as the permission mode does for plan and bypass.
  tone?: string
  align?: 'start' | 'end'
  placement?: 'above' | 'below'
  size?: PickerSize
  // Only the picked option's icon on the button; every option then needs one.
  iconOnly?: boolean
  buttonIcon?: ReactNode
  search?: { label: string; empty: string }
  // Marks the chosen option in a lead slot instead of at the row's end, for options that also
  // carry a mark of their own there, as the runtime location's add row does.
  checkAtStart?: boolean
  // What else the menu offers below the choices, as a folder picker beside recent projects.
  footer?: (close: () => void) => ReactNode
}) {
  const picked = options.find((option) => option.value === value)
  const current = picked?.label ?? placeholder
  const icon = buttonIcon ?? picked?.icon
  const shown = iconOnly ? picked?.icon : buttonIcon ? <span className="chat-picker-button-icon-value"><span aria-hidden="true">{buttonIcon}</span><span>{current}</span></span> : icon ? <><span className="chat-picker-icon" aria-hidden="true">{icon}</span>{current}</> : current
  return (
    <PickerShell id={id} label={label} spoken={`${label}：${current}`} tone={tone} disabled={disabled} title={title} align={align} placement={placement} size={size} iconOnly={iconOnly} lead={lead} value={shown}>
      {(close) => (
        <>
          {!search && <div className="chat-picker-heading">{label}</div>}
          <PickerChoices heading={label} options={options} value={value} search={search} checkAtStart={checkAtStart} onAction={close} onSelect={(next) => {
            close()
            if (next !== value) onChange(next)
          }} />
          {footer && <><div className="menu-separator" role="separator" />{footer(close)}</>}
        </>
      )}
    </PickerShell>
  )
}

function usePickerSearch() {
  const [query, setQuery] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)
  const onQuery = (next: string) => {
    setQuery(next)
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }
  return { query, scrollRef, onQuery }
}

function ModelHeading({ onRefresh, refreshing = false, refreshFailed = false }: {
  onRefresh?: () => void
  refreshing?: boolean
  refreshFailed?: boolean
}) {
  if (!onRefresh) return <div className="chat-picker-heading">{t('AgentModelPicker.model')}</div>
  const refreshLabel = t(refreshing ? 'AgentModelPicker.refreshingModels' : refreshFailed ? 'AgentModelPicker.refreshFailed' : 'AgentModelPicker.refreshModels')
  return (
    <div className="chat-picker-heading-row">
      <div className="chat-picker-heading">{t('AgentModelPicker.model')}</div>
      <button
        type="button"
        className="tool-button chat-picker-refresh"
        disabled={refreshing}
        aria-busy={refreshing || undefined}
        data-tone={refreshFailed && !refreshing ? 'warning' : undefined}
        aria-label={refreshLabel}
        title={refreshLabel}
        onClick={onRefresh}
      >
        <RefreshIcon />
      </button>
    </div>
  )
}

function PickerSearchHeader({ heading, header, label, query, onQuery, onEnter }: {
  heading: string
  header?: ReactNode
  label: string
  query: string
  onQuery: (next: string) => void
  onEnter: () => void
}) {
  const composing = useRef(false)
  return (
    <div className="chat-picker-header">
      {header ?? <div className="chat-picker-heading">{heading}</div>}
      <input
        className="input menu-search"
        data-menu-search=""
        aria-label={label}
        placeholder={label}
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        onCompositionStart={() => { composing.current = true }}
        onCompositionEnd={() => { composing.current = false }}
        onKeyDown={(event) => {
          if (!shouldSubmitPickerSearch({
            key: event.key,
            isComposing: composing.current || event.nativeEvent.isComposing,
            keyCode: event.nativeEvent.keyCode
          })) return
          event.preventDefault()
          onEnter()
        }}
      />
    </div>
  )
}

export function PickerChoices({ heading, options, value, search, checkAtStart = false, onAction, onSelect }: {
  heading: string
  options: readonly PickerOption[]
  value: string | null
  search?: { label: string; empty: string }
  checkAtStart?: boolean
  onAction?: () => void
  onSelect: (value: string) => void
}) {
  const { query, scrollRef, onQuery } = usePickerSearch()
  const items = (shown: readonly PickerOption[]) => shown.map((option, index) => <Fragment key={option.value}>
    {option.section && option.section !== shown[index - 1]?.section && <div className="chat-picker-heading chat-picker-section" role="presentation">{option.section}</div>}
    <PickerItem option={option} checked={option.value === value} checkAtStart={checkAtStart} onAction={onAction} onSelect={() => onSelect(option.value)} />
  </Fragment>)
  if (!search) return <>{items(options)}</>
  const shown = keepPickerSections(filterPickerOptions(options, query), options)
  return (
    <>
      <PickerSearchHeader
        heading={heading}
        label={search.label}
        query={query}
        onQuery={onQuery}
        onEnter={() => {
          const first = firstMatchingOption(shown, query)
          if (first) onSelect(first.value)
        }}
      />
      <div ref={scrollRef} className="chat-picker-scroll" data-menu-scroll="">
        {items(shown)}
        {shown.length === 0 && <p className="menu-note">{search.empty}</p>}
      </div>
    </>
  )
}

export type ModelOption = PickerOption & { efforts: readonly PickerOption[] }

// The menu's way back to the default: an entry above the models, checked while nothing is picked
// explicitly, so a picked model can always be given back to the one the agent would run anyway.
export type ModelDefaultChoice = { label: string; description?: string | null }

export function ChatModelMenu({ models, model, effort, switching, efforts, footer, defaultChoice, onPickModel, onDefault, onEffort, onRefresh, refreshing = false, refreshFailed = false }: {
  models: readonly ModelOption[]
  model: string | null
  effort: string | null
  switching: string | null
  efforts: readonly PickerOption[]
  // Replaces the effort chips below the list, as the settings picker's rows do.
  footer?: ReactNode
  defaultChoice?: ModelDefaultChoice | null
  onPickModel: (option: ModelOption) => void
  onDefault?: () => void
  onEffort: (effort: string) => void
  onRefresh?: () => void
  refreshing?: boolean
  refreshFailed?: boolean
}) {
  const { query, scrollRef, onQuery } = usePickerSearch()
  const searchable = models.length > 1
  const shown = searchable ? filterPickerOptions(models, query) : models
  const heading = <ModelHeading onRefresh={onRefresh} refreshing={refreshing} refreshFailed={refreshFailed} />
  return (
    <>
      {searchable && (
        <PickerSearchHeader
          heading={t('AgentModelPicker.model')}
          header={heading}
          label={t('ChatPicker.searchModels')}
          query={query}
          onQuery={onQuery}
          onEnter={() => {
            const first = firstMatchingOption(shown, query)
            if (first) onPickModel(first)
          }}
        />
      )}
      <div ref={scrollRef} className="chat-picker-scroll" data-menu-scroll="">
        {!searchable && heading}
        {defaultChoice && <PickerItem option={{ value: '', label: defaultChoice.label, description: defaultChoice.description ?? null }} checked={model === null && switching === null} onSelect={() => onDefault?.()} />}
        {shown.map((option) => (
          <PickerItem
            key={option.value}
            option={option}
            checked={option.value === (switching ?? model)}
            onSelect={() => onPickModel(option)}
          />
        ))}
        {searchable && shown.length === 0 && <p className="menu-note">{t('ChatPicker.noMatchingModels')}</p>}
      </div>
      {footer !== undefined ? footer : efforts.length > 0 && (
        <div className="chat-picker-efforts">
          <div className="chat-picker-heading">{t('ChatPicker.reasoningEffort_373')}</div>
          <div className="chat-picker-chips" data-menu-group="">
            {efforts.map((each) => (
              <button
                key={each.value}
                type="button"
                role="menuitemradio"
                aria-checked={switching === null && each.value === effort}
                className="chat-picker-chip"
                title={each.description ?? undefined}
                disabled={switching !== null}
                onClick={() => {
                  if (each.value !== effort) onEffort(each.value)
                }}
              >
                {each.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  )
}

// The model and how hard it thinks, as one button: "Opus 5.5 · 高". Its menu puts the models
// in their own scroller above a fixed effort footer so a long list cannot scroll or shake the chips.
// Picking a model that has efforts keeps the menu open for them. A caller that keeps a default opens
// the menu with the way back to it.
export function ChatModelPicker({ models, model, resolvedModel, effort, onModel, onEffort, defaultChoice = null, onDefault, disabled = false, title, tone, align = 'end', placement, size, lead, onRefresh, refreshing = false, refreshFailed = false }: {
  models: readonly ModelOption[]
  model: string | null
  // What runs while nothing is picked, which the button names even as the menu keeps the default
  // checked. Absent, the picked model is what runs.
  resolvedModel?: string | null
  effort: string | null
  onModel: (model: string) => void
  onEffort: (effort: string) => void
  // The menu's way back to the default, when the caller keeps one.
  defaultChoice?: ModelDefaultChoice | null
  onDefault?: () => void
  disabled?: boolean
  title?: string
  tone?: string
  align?: 'start' | 'end'
  placement?: 'above' | 'below'
  size?: PickerSize
  lead?: ReactNode
  onRefresh?: () => void
  refreshing?: boolean
  refreshFailed?: boolean
}) {
  // A switch a running agent has yet to confirm: its efforts show, but wait for it.
  const [picked, setPicked] = useState<string | null>(null)
  const switching = picked !== null && picked !== model ? picked : null
  const shown = models.find((each) => each.value === (switching ?? model ?? resolvedModel))
  const efforts = shown?.efforts ?? []
  const modelLabel = models.find((each) => each.value === (resolvedModel ?? model))?.label ?? t('ChatPicker.defaultModel')
  const effortLabel = models.find((each) => each.value === (resolvedModel ?? model))?.efforts.find((each) => each.value === effort)?.label ?? null
  const forget = useCallback(() => setPicked(null), [])
  return (
    <PickerShell
      label={t('ChatPicker.modelAndReasoningEffort')}
      spoken={t('ChatPicker.model', { modelLabel: modelLabel, value2: effortLabel ? t('ChatPicker.reasoningEffort', { effortLabel: effortLabel }) : '' })}
      tone={tone}
      disabled={disabled}
      title={title}
      align={align}
      placement={placement}
      size={size}
      lead={lead}
      value={<>{modelLabel}{effortLabel && <span className="chat-picker-suffix"> · {effortLabel}</span>}</>}
      onClose={forget}
    >
      {(close) => (
        <ChatModelMenu
          models={models}
          model={model}
          effort={effort}
          switching={switching}
          efforts={efforts}
          defaultChoice={defaultChoice}
          onDefault={onDefault && (() => {
            close()
            onDefault()
          })}
          onPickModel={(option) => {
            if (option.efforts.length === 0) close()
            else setPicked(option.value)
            if (option.value !== model) onModel(option.value)
          }}
          onEffort={onEffort}
          onRefresh={onRefresh}
          refreshing={refreshing}
          refreshFailed={refreshFailed}
        />
      )}
    </PickerShell>
  )
}
