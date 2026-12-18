import { useLayoutEffect, useRef, useState } from 'react'
import { t } from '../i18n'
import type { ChatQuote } from '../chat-quotes'
import { CloseIcon, QuoteIcon } from './icons'

export function releaseNotingQuote(current: string | null, quoteId: string): string | null {
  return current === quoteId ? null : current
}

// The passages quoted into the next message, above the input, and a way to drop each. A bare quote
// keeps to one line; its note opens on a line of its own below it only once asked for, so an empty
// one takes no room and a written one is not squeezed beside the passage. Enter in it goes on to
// the message.
export function QuoteCards({ quotes, onNote, onRemove, onDone }: {
  quotes: readonly ChatQuote[]
  onNote: (id: string, note: string) => void
  onRemove: (id: string) => void
  onDone: () => void
}) {
  const [noting, setNoting] = useState<string | null>(null)
  const list = useRef<HTMLUListElement>(null)
  const previousQuotes = useRef(quotes)
  useLayoutEffect(() => {
    const previous = previousQuotes.current
    previousQuotes.current = quotes
    const element = list.current
    if (element && quotes.length > previous.length && quotes[previous.length - 1]?.id === previous.at(-1)?.id) {
      element.scrollTop = element.scrollHeight
    }
  }, [quotes])

  return (
    <ul ref={list} className="chat-quotes" aria-label={t('ChatQuoteCards.quotedPassage')}>
      {quotes.map((quote) => {
        const noted = quote.note !== '' || noting === quote.id
        return (
          <li key={quote.id} className="chat-quote-card">
            <span className="chat-quote-icon" aria-hidden="true"><QuoteIcon /></span>
            <div className="chat-quote-body">
              <p className="chat-quote-text" title={quote.text}>{quote.text}</p>
              {noted && <input
                className="chat-quote-note"
                value={quote.note}
                autoFocus={noting === quote.id}
                placeholder={t('ChatQuoteCards.commentOnThisPassageOptional')}
                aria-label={t('ChatQuoteCards.commentOnThisQuote')}
                onFocus={() => setNoting(quote.id)}
                onChange={(event) => onNote(quote.id, event.target.value)}
                onBlur={() => setNoting((current) => releaseNotingQuote(current, quote.id))}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    onDone()
                  }
                }}
              />}
            </div>
            {!noted && <button
              type="button"
              className="chat-quote-add-note"
              // Keep the open note input mounted across mousedown so collapsing it does not shift this button away before click.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setNoting(quote.id)}
            >
              {t('ChatQuoteCards.addNote')}
            </button>}
            <button
              type="button"
              className="chat-quote-remove"
              aria-label={t('ChatQuoteCards.removeQuote')}
              data-tooltip={t('ChatQuoteCards.remove')}
              data-tooltip-side="top-end"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setNoting((current) => releaseNotingQuote(current, quote.id))
                onRemove(quote.id)
              }}
            >
              <CloseIcon />
            </button>
          </li>
        )
      })}
    </ul>
  )
}
