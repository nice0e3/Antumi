import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ChatQuote } from '../chat-quotes'
import { setLocale } from '../i18n'
import { QuoteCards, releaseNotingQuote } from './ChatQuoteCards'

beforeEach(() => {
  setLocale('zh-CN')
})

describe('QuoteCards', () => {
  it('shows add-note for bare quotes and renders an input for noted quotes', () => {
    const quotes: ChatQuote[] = [
      { id: 'q1', source: null, text: 'first quoted passage', note: '' },
      { id: 'q2', source: null, text: 'second quoted passage', note: '已有备注' }
    ]
    const html = renderToStaticMarkup(createElement(QuoteCards, {
      quotes,
      onNote: () => {},
      onRemove: () => {},
      onDone: () => {}
    }))
    expect(html).toContain('first quoted passage')
    expect(html).toContain('加备注')
    expect(html).toContain('value="已有备注"')
  })

  it('only clears noting state when the released quote is still the active one', () => {
    expect(releaseNotingQuote('q1', 'q1')).toBeNull()
    expect(releaseNotingQuote('q2', 'q1')).toBe('q2')
    expect(releaseNotingQuote(null, 'q1')).toBeNull()
  })
})
