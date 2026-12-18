import { t, tr } from '../i18n'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { chatFindRanges, nextFindIndex, targetFindIndex, type FindTarget } from '../chat-find'
import { isShortcut, recordingShortcut } from '../keyboard-shortcuts'
import { modalOverlayOpen } from '../panel-shortcuts'
import { paneOwnsShortcuts, useConversationPane } from './conversation-pane'
import { ArrowDownIcon, CloseIcon, SearchIcon } from './icons'

export type ChatHistoryResult = 'loaded' | 'done' | 'failed'

// seek counts finds opened from outside the chat, by a search that found the words there: those
// start at the message it found them in (target), else at the last match, as the search reports
// the latest. A second one on the same words starts there again.
type FindState = { id: string; open: boolean; query: string; seek: number; target: FindTarget | null }

export function useChatFindState(id: string) {
  const [state, setState] = useState<FindState>({ id, open: false, query: '', seek: 0, target: null })
  const setOpen = useCallback((open: boolean) => setState((previous) => {
    if (!open && previous.id === id && !previous.open) return previous
    return { id, open, query: previous.id === id && open ? previous.query : '', seek: 0, target: null }
  }), [id])
  const setQuery = useCallback((query: string) => setState({ id, open: true, query, seek: 0, target: null }), [id])
  const seekFound = useCallback((query: string, target: FindTarget | null) => setState((previous) => ({ id, open: true, query, seek: previous.seek + 1, target })), [id])
  const open = state.id === id && state.open
  const query = state.id === id ? state.query : ''
  const seek = state.id === id ? state.seek : 0
  const target = state.id === id ? state.target : null
  return { open, query, seek, target, searching: open && Boolean(query.trim()), setOpen, setQuery, seekFound }
}

export function ownsShortcut(scope: { getClientRects(): { length: number } } | null, target: EventTarget | null): boolean {
  if (!scope?.getClientRects().length) return false
  if (target instanceof Element && target.closest('.side-panel, .utility-panel-dock, .xterm, dialog, [role="dialog"], [role="menu"]')) return false
  return !modalOverlayOpen()
}

export function ChatFind({ state, scope, container, onOpen, loadOlder, hasOlder = false }: {
  state: ReturnType<typeof useChatFindState>
  scope: RefObject<HTMLElement | null>
  container: RefObject<HTMLElement | null>
  onOpen: () => void
  loadOlder?: () => Promise<ChatHistoryResult>
  hasOlder?: boolean
}) {
  const { open, query, seek, target, setOpen, setQuery } = state
  // Two chats side by side are both on screen; the keys go to the one in front.
  const owns = paneOwnsShortcuts(useConversationPane())
  const input = useRef<HTMLInputElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const matches = useRef<Range[]>([])
  const current = useRef(0)
  const [result, setResult] = useState({ index: 0, count: 0 })
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)

  const mark = useCallback(() => {
    if (typeof CSS === 'undefined' || !('highlights' in CSS)) return
    CSS.highlights.set('antumi-chat-find', new Highlight(...matches.current))
    const active = matches.current[current.current]
    const highlight = new Highlight(...(active ? [active] : []))
    highlight.priority = 1
    CSS.highlights.set('antumi-chat-find-current', highlight)
  }, [])
  const scroll = useCallback(() => {
    const range = matches.current[current.current]
    const list = container.current
    if (!range || !list) return
    // Tool output, code and thoughts can each scroll inside the chat list.
    for (let element = range.startContainer.parentElement; element && element !== list; element = element.parentElement) {
      const style = getComputedStyle(element)
      const bounds = range.getBoundingClientRect()
      const box = element.getBoundingClientRect()
      if (/auto|scroll/.test(style.overflowY) && element.scrollHeight > element.clientHeight) {
        element.scrollTop += bounds.top - box.top - element.clientHeight / 2 + bounds.height / 2
      }
      if (/auto|scroll/.test(style.overflowX) && (bounds.left < box.left || bounds.right > box.right)) {
        element.scrollLeft += bounds.left - box.left - element.clientWidth / 2 + bounds.width / 2
      }
    }
    const bounds = range.getBoundingClientRect()
    list.scrollTo({ top: list.scrollTop + bounds.top - list.getBoundingClientRect().top - list.clientHeight / 2 + bounds.height / 2 })
  }, [container])
  // A target still to reach: its turn may come in with older history after find has opened.
  const seeking = useRef<FindTarget | null>(null)
  const next = useCallback((direction: number) => {
    seeking.current = null
    current.current = nextFindIndex(current.current, direction, matches.current.length)
    setResult({ index: current.current, count: matches.current.length })
    mark()
    scroll()
  }, [mark, scroll])
  const close = useCallback(() => {
    setOpen(false)
    if (previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true })
  }, [setOpen])

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!owns || event.defaultPrevented || event.isComposing || recordingShortcut() || !ownsShortcut(scope.current, event.target)) return
      const previous = isShortcut('find-previous', event)
      if (isShortcut('find-content', event)) {
        event.preventDefault()
        event.stopPropagation()
        if (!open) {
          previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
          const selected = document.getSelection()
          if (selected?.anchorNode && container.current?.contains(selected.anchorNode)) {
            const text = selected.toString()
            if (text.trim() && text.length <= 256) setQuery(text)
          }
        }
        onOpen()
        setOpen(true)
        requestAnimationFrame(() => { input.current?.focus(); input.current?.select() })
      } else if (open && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close()
      } else if (open && (isShortcut('find-next', event) || previous)) {
        event.preventDefault()
        event.stopPropagation()
        next(previous ? -1 : 1)
      }
    }
    window.addEventListener('keydown', keys, true)
    return () => window.removeEventListener('keydown', keys, true)
  }, [owns, scope, container, open, setOpen, setQuery, onOpen, close, next])

  useEffect(() => {
    const list = container.current
    matches.current = []
    current.current = 0
    setResult({ index: 0, count: 0 })
    if (!open || !list || !query.trim()) return
    let frame = 0
    let first = true
    seeking.current = seek ? target : null
    const refresh = () => {
      const active = matches.current[current.current]
      const ranges = chatFindRanges(list, query)
      const preserved = active ? ranges.findIndex((range) => range.startContainer === active.startContainer && range.startOffset === active.startOffset) : -1
      const found = seeking.current ? targetFindIndex(ranges, [...list.querySelectorAll<HTMLElement>('[data-entry-key]')], seeking.current) : -1
      if (found >= 0) seeking.current = null
      current.current = found >= 0 ? found
        : first && seek ? Math.max(0, ranges.length - 1)
          : preserved >= 0 ? preserved : Math.min(current.current, Math.max(0, ranges.length - 1))
      matches.current = ranges
      setResult({ index: current.current, count: ranges.length })
      mark()
      if ((first || found >= 0) && ranges.length) { first = false; scroll() }
    }
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(refresh) }
    const observer = new MutationObserver(schedule)
    observer.observe(list, { childList: true, characterData: true, subtree: true })
    const debounce = setTimeout(schedule, 150)
    return () => { clearTimeout(debounce); cancelAnimationFrame(frame); observer.disconnect() }
  }, [open, query, seek, target, container, mark, scroll])

  useEffect(() => {
    return () => {
      if (typeof CSS !== 'undefined' && 'highlights' in CSS) {
        CSS.highlights.delete('antumi-chat-find')
        CSS.highlights.delete('antumi-chat-find-current')
      }
    }
  }, [open, query])

  useEffect(() => {
    if (!open || !query.trim() || !hasOlder || !loadOlder) { setLoading(false); setFailed(false); return }
    let cancelled = false
    setLoading(true)
    setFailed(false)
    const load = async () => {
      try {
        while (!cancelled) {
          const result = await loadOlder()
          if (result !== 'loaded') { if (!cancelled) setFailed(result === 'failed'); break }
        }
      } catch { if (!cancelled) setFailed(true) }
      finally { if (!cancelled) setLoading(false) }
    }
    void load()
    return () => { cancelled = true }
  }, [open, query, hasOlder, loadOlder, retry])

  if (!open) return null
  return (
    <div className="chat-find" role="search" aria-label={t('ChatFind.searchThisChat')}>
      <div className="chat-find-bar">
        <SearchIcon />
        <input ref={input} className="chat-find-input" type="search" aria-label={t('ChatFind.searchCurrentChat')} placeholder={t('ChatFind.searchCurrentChat')} value={query}
          title={t('ChatFind.searchTemporarilyExpandsFoldedContentAndLoadsEarlier')}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); next(event.shiftKey ? -1 : 1) }
          }} />
        <span className="chat-find-count" role="status" aria-live="polite">{loading ? t('ChatFind.loading') : `${result.count ? result.index + 1 : 0} / ${result.count}`}</span>
        <button type="button" className="tool-button chat-find-previous" aria-label={t('ChatFind.previousResult')} data-tooltip={t('ChatFind.previousResultShiftEnter')} disabled={!result.count} onClick={() => next(-1)}><ArrowDownIcon /></button>
        <button type="button" className="tool-button" aria-label={t('ChatFind.nextResult')} data-tooltip={t('ChatFind.nextResultEnter')} disabled={!result.count} onClick={() => next(1)}><ArrowDownIcon /></button>
        <button type="button" className="tool-button" aria-label={t('ChatFind.closeSearch')} data-tooltip={t('ChatFind.closeSearchEsc')} onClick={close}><CloseIcon /></button>
      </div>
      {failed && <div className="chat-find-error" role="status">{tr('ChatFind.failedToLoadEarlierMessages', { value1: <button type="button" className="link-button" onClick={() => setRetry((value) => value + 1)}>{t('ChatContextMenu.retry')}</button> })}</div>}
    </div>
  )
}
