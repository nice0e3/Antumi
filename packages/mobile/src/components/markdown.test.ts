import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { openURL } = vi.hoisted(() => ({
  openURL: vi.fn<(url: string) => Promise<void>>(() => Promise.resolve())
}))

vi.mock('react-native', () => ({
  Linking: { openURL },
  Platform: { OS: 'android' },
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T>(styles: T): T => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  useColorScheme: () => 'light'
}))

vi.mock('react-native-svg', () => ({ SvgXml: 'SvgXml' }))

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return { ...actual, useMemo: <T>(factory: () => T) => factory() }
})

// Called outside a render, where the palette store's hook cannot run.
vi.mock('../theme', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../theme')>()
  return { ...actual, useTheme: () => actual.PALETTES.terracotta.light }
})

import { Markdown } from './markdown'
import { useTheme } from '../theme'

interface ElementProps {
  children?: ReactNode
  onPress?: () => void
  style?: unknown
}

function collectElements(node: ReactNode, out: ReactElement<ElementProps>[] = []): ReactElement<ElementProps>[] {
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, out)
  } else if (isValidElement<ElementProps>(node)) {
    out.push(node)
    collectElements(node.props.children, out)
  }
  return out
}

function textContent(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textContent).join('')
  if (isValidElement<ElementProps>(node)) return textContent(node.props.children)
  return ''
}

function hasFontWeightBold(style: unknown): boolean {
  if (Array.isArray(style)) return style.some(hasFontWeightBold)
  return Boolean(style && typeof style === 'object' && 'fontWeight' in style && style.fontWeight === '700')
}

function hasAccentColor(style: unknown): boolean {
  if (Array.isArray(style)) return style.some(hasAccentColor)
  return Boolean(style && typeof style === 'object' && 'color' in style && style.color === useTheme().accent)
}

describe('Markdown component link filtering', () => {
  beforeEach(() => {
    openURL.mockClear()
  })

  it('opens only web pages and Obsidian notes, and draws other links as plain text', () => {
    const source = [
      'Visit [docs](HTTPS://EXAMPLE.COM/Guide), [**call**](tel:10086), [script](javascript:alert(1)), [local](file:///etc/passwd), [entity](&#106;avascript:alert(1)), <tel:10086>, and <https://antumi.app>.',
      '',
      '> Quote with [intent](intent://open), [site](http://localhost:3000) and [note](obsidian://open?vault=notes)',
      '',
      '| Col | Link |',
      '| --- | --- |',
      '| bad | [mail](mailto:a@b.com) |',
      '| ok | [repo](https://github.com/flyhero/antumi) |'
    ].join('\n')

    const tree = Markdown({ text: source })
    const elements = collectElements(tree)
    const clickable = elements.filter((el) => typeof el.props.onPress === 'function')

    expect(clickable.map((el) => textContent(el))).toEqual([
      'docs',
      'https://antumi.app',
      'site',
      'note',
      'repo'
    ])
    for (const el of clickable) {
      expect(hasAccentColor(el.props.style)).toBe(true)
      el.props.onPress?.()
    }
    expect(openURL.mock.calls.map(([url]) => url)).toEqual([
      'https://EXAMPLE.COM/Guide',
      'https://antumi.app',
      'http://localhost:3000',
      'obsidian://open?vault=notes',
      'https://github.com/flyhero/antumi'
    ])

    // Downgraded links keep their label and nested styling, without accent color or onPress.
    const fullText = textContent(tree)
    expect(fullText).toContain('call')
    expect(fullText).toContain('script')
    expect(fullText).toContain('local')
    expect(fullText).toContain('intent')
    expect(fullText).toContain('mail')
    const boldCall = elements.find((el) => textContent(el) === 'call' && hasFontWeightBold(el.props.style))
    expect(boldCall).toBeDefined()
    expect(boldCall?.props.onPress).toBeUndefined()
    const downgradedCallWrapper = elements.find((el) => textContent(el) === 'call' && el !== boldCall)
    expect(downgradedCallWrapper?.props.onPress).toBeUndefined()
    expect(hasAccentColor(downgradedCallWrapper?.props.style)).toBe(false)
  })
})

it('draws HTML line breaks in table cells as native line breaks', () => {
  const tree = Markdown({ text: '| Steps |\n| --- |\n| First<br>Second<br />Third |' })
  expect(textContent(tree)).toContain('First\nSecond\nThird')
})
