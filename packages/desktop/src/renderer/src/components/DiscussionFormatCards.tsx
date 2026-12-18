import { useRef, type ComponentType, type KeyboardEvent } from 'react'
import type { DiscussionFormat } from '@antumi/protocol'
import { t } from '../i18n'
import { DISCUSSION_FORMATS, type FormatChoice } from '../discussion-formats'
import { ChatIcon, GroupChatIcon, PenLineIcon, SearchIcon, SparkIcon } from './icons'

const ICONS: Readonly<Record<FormatChoice, ComponentType>> = { auto: SparkIcon, roundtable: GroupChatIcon, review: PenLineIcon, research: SearchIcon, free: ChatIcon }

// The new group chat's formats side by side, one picked, as a radio group: arrows move the pick.
// Auto, picked, names the format it now runs. A pick core cannot run shows as the one it falls to.
export function DiscussionFormatCards({ choices, value, resolved, disabled, onChange }: {
  choices: readonly FormatChoice[]
  value: FormatChoice
  resolved: DiscussionFormat
  disabled: boolean
  onChange: (choice: FormatChoice) => void
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const shown = choices.includes(value) ? value : resolved
  const pick = (index: number) => {
    const at = (index + choices.length) % choices.length
    const next = choices[at]
    if (!next) return
    onChange(next)
    buttons.current[at]?.focus()
  }
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (step !== undefined) pick(index + step)
    else if (event.key === 'Home') pick(0)
    else if (event.key === 'End') pick(choices.length - 1)
    else return
    event.preventDefault()
  }
  return (
    <div className="discussion-draft-formats" role="radiogroup" aria-label={t('discussionFormats.label')}>
      {choices.map((choice, index) => {
        const Icon = ICONS[choice]
        const checked = choice === shown
        const auto = choice === 'auto'
        return (
          <button
            key={choice}
            ref={(element) => { buttons.current[index] = element }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className="discussion-draft-format-card"
            disabled={disabled}
            onClick={() => onChange(choice)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            <span className="discussion-draft-format-icon" aria-hidden="true"><Icon /></span>
            <span className="discussion-draft-format-name">{auto ? checked ? t('discussionFormats.autoWith', { format: DISCUSSION_FORMATS[resolved].label }) : t('discussionFormats.auto') : DISCUSSION_FORMATS[choice].label}</span>
            <span className="discussion-draft-format-description">{auto ? t('discussionFormats.autoDescription') : DISCUSSION_FORMATS[choice].description}</span>
          </button>
        )
      })}
    </div>
  )
}
