import { getLocale, t, tr } from '../i18n'
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject, type TextareaHTMLAttributes } from 'react'
import type { EditorView } from '@codemirror/view'
import { isolateHistory } from '@codemirror/commands'
import { commandRange, commandSelection, expandPrompt, insertCommand, matchCommands, offeredCommands, typedAntumiCommand, type CommandEntry } from '../chat-commands'
import type { Mention } from '../chat-mentions'

const ANTUMI_LABEL = () => t('ChatCommandMenu.myCommands')

type InputProps = Pick<TextareaHTMLAttributes<HTMLTextAreaElement>, 'aria-autocomplete' | 'aria-expanded' | 'aria-controls' | 'aria-activedescendant'>

function CommandOption({ entry, prefix, id, active, onHover, onPick }: {
  entry: CommandEntry
  prefix: '/' | '$'
  id: string
  active: boolean
  onHover: () => void
  onPick: () => void
}) {
  const row = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (active) row.current?.scrollIntoView({ block: 'nearest' })
  }, [active])
  return (
    <li
      ref={row}
      id={id}
      role="option"
      aria-selected={active}
      className="chat-command-option"
      // Keeps the focus in the input, which goes on taking the keys.
      onMouseDown={(event) => event.preventDefault()}
      // Only a pointer that moves picks a row: the list appearing or changing under a resting one
      // must not take the highlight from the keys.
      onMouseMove={(event) => {
        if (!active && (event.movementX !== 0 || event.movementY !== 0)) onHover()
      }}
      onClick={onPick}
    >
      <span className="chat-command-option-name mono">{prefix}{entry.name}</span>
      {entry.argumentHint && <span className="chat-command-option-hint mono">{entry.argumentHint}</span>}
      <span className="chat-command-option-description">{entry.description}</span>
    </li>
  )
}

// The commands whose names match what follows a / at the caret, above the input: at the start of
// the input, the user's own first, then the agent's commands, then its skills; mid-text, only
// skills. Enter runs the one picked (the user's own expands into the input, a solo leading agent
// command is sent, a skill or mid-text pick waits in the input), Tab only completes its name,
// Esc puts the list away until the text changes.
export function useChatCommandMenu({ text, caret = text.length, mentions = [], entries, agentLabel, input, sendCommand, completeOnly = false, loading = false, suppressed = false }: {
  text: string
  caret?: number
  mentions?: readonly Pick<Mention, 'start' | 'end'>[]
  entries: readonly CommandEntry[]
  agentLabel: string
  input: RefObject<EditorView | null>
  sendCommand: (text: string) => void
  completeOnly?: boolean
  loading?: boolean
  suppressed?: boolean
}): {
  menu: ReactNode
  inputProps: InputProps
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => boolean
  onPaste: (text: string) => void
  expand: (text: string) => string | null
} {
  const listId = useId()
  const [highlight, setHighlight] = useState(0)
  const [closedAt, setClosedAt] = useState<string | null>(null)
  const range = commandRange(text, caret, mentions)
  const query = range?.query ?? null
  const prefix = range?.leadingSlash ? '/' : '$'
  const bareDollar = range !== null && query === '' && text[range.start] === '$'
  const shown = useMemo(() => {
    const matches = range === null ? [] : matchCommands(offeredCommands(entries, range), range.query)
    const agent = matches.flatMap((entry) => entry.source === 'agent' ? [entry] : [])
    return [...matches.filter((entry) => entry.source === 'antumi'), ...agent.filter((entry) => entry.kind !== 'skill'), ...agent.filter((entry) => entry.kind === 'skill')]
  }, [entries, range?.leadingSlash, query, getLocale()])
  // Mid-text, a list still loading would take the Enter meant to send the message.
  const open = !suppressed && query !== null && text !== closedAt && (shown.length > 0 || (loading && range?.leadingSlash === true))
  const active = Math.min(highlight, shown.length - 1)
  useEffect(() => setHighlight(0), [query, range?.leadingSlash])
  useEffect(() => {
    if (query === null) setClosedAt(null)
  }, [query])

  const replace = (next: string) => {
    const view = input.current
    if (!view || !range) return
    const placed = insertCommand(view.state.doc.toString(), range, next)
    // Complete the text and place the caret together; mapping an insertion keeps it before the suffix.
    view.dispatch({ changes: { from: placed.from, to: placed.to, insert: placed.insert }, selection: { anchor: placed.caret }, annotations: isolateHistory.of('full'), userEvent: 'input.complete' })
    view.focus()
  }
  const pick = (entry: CommandEntry, complete: boolean) => {
    if (!range) return
    const hasTrailing = text.slice(range.end).trim() !== ''
    const selected = commandSelection(entry, complete || ((completeOnly || !range.leadingSlash || hasTrailing) && entry.source === 'agent'), prefix)
    if (selected.send) {
      setClosedAt(selected.text)
      sendCommand(selected.text)
    } else {
      replace(selected.text)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): boolean => {
    if (!open || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return false
    const entry = shown[active]
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1
      if (shown.length > 0) setHighlight((active + step + shown.length) % shown.length)
    } else if (event.key === 'Escape') {
      setClosedAt(text)
    } else if ((event.key === 'Enter' && !event.shiftKey) || (event.key === 'Tab' && !event.shiftKey)) {
      if (event.key === 'Enter' && bareDollar) return false
      if (entry) pick(entry, event.key === 'Tab')
    } else {
      return false
    }
    event.preventDefault()
    return true
  }

  const onPaste = (pasted: string) => {
    const view = input.current
    if (!pasted || !view) return
    const { from, to } = view.state.selection.main
    const next = view.state.doc.sliceString(0, from) + pasted + view.state.doc.sliceString(to)
    const pastedRange = commandRange(next, from + pasted.length)
    const name = pastedRange?.query.toLowerCase()
    // A pasted path can look like a partial command. Keep it literal until the user types again.
    if (name && !entries.some((entry) => entry.name.toLowerCase() === name)) setClosedAt(next)
  }

  // Before a message goes, the user's own command it names expands into the input instead.
  const expand = (value: string): string | null => {
    const typed = typedAntumiCommand(value, entries)
    if (!typed || typed.command.run) return null
    const expanded = expandPrompt(typed.command.prompt, typed.args)
    return expanded === value.trim() ? null : expanded
  }

  const optionId = (index: number) => `${listId}-${index}`
  const group = (id: string, label: string, accept: (entry: CommandEntry) => boolean) => {
    const rows = shown.map((entry, index) => ({ entry, index })).filter(({ entry }) => accept(entry))
    if (rows.length === 0) return null
    return (
      <li role="presentation" className="chat-command-group">
        <div className="menu-label">{label}</div>
        <ul role="group" aria-label={label} className="menu-list">
          {rows.map(({ entry, index }) => (
            <CommandOption
              key={`${id}:${entry.name}`}
              entry={entry}
              prefix={prefix}
              id={optionId(index)}
              active={index === active}
              onHover={() => setHighlight(index)}
              onPick={() => pick(entry, false)}
            />
          ))}
        </ul>
      </li>
    )
  }

  const menu = open ? (
    <div className="menu menu-up chat-command-menu">
      <ul id={listId} role="listbox" aria-label={t('ChatCommandMenu.slashCommands')} aria-busy={loading || undefined} className="menu-list">
        {loading && <li role="presentation" className="menu-label">{t('ChatCommandMenu.loading')}</li>}
        {group('antumi', ANTUMI_LABEL(), (entry) => entry.source === 'antumi')}
        {group('command', t('ChatCommandMenu.commands', { agentLabel: agentLabel }), (entry) => entry.source === 'agent' && entry.kind !== 'skill')}
        {group('skill', t('ChatCommandMenu.skills'), (entry) => entry.source === 'agent' && entry.kind === 'skill')}
      </ul>
      <div className="chat-command-keys" aria-hidden="true">{bareDollar ? tr('ChatCommandMenu.completeOrClose', { tab: <kbd>Tab</kbd>, esc: <kbd>Esc</kbd> }) : tr('ChatCommandMenu.navigateSelectCompleteClose', { value1: <kbd>↑↓</kbd>, value2: <kbd>Enter</kbd>, value3: <kbd>Tab</kbd>, value4: <kbd>Esc</kbd> })}</div>
    </div>
  ) : null

  const inputProps: InputProps = {
    'aria-autocomplete': 'list',
    'aria-expanded': open,
    'aria-controls': open ? listId : undefined,
    'aria-activedescendant': open && active >= 0 ? optionId(active) : undefined
  }
  return { menu, inputProps, onKeyDown, onPaste, expand }
}
