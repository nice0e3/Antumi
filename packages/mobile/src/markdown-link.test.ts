import { describe, expect, it } from 'vitest'
import { safeMarkdownLink } from './markdown-link'

describe('safeMarkdownLink', () => {
  it('lets web pages and Obsidian notes open, with the scheme in lowercase', () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['https://example.com', 'https://example.com'],
      ['http://localhost:3000/path?a=1#top', 'http://localhost:3000/path?a=1#top'],
      ['HTTPS://EXAMPLE.COM/Docs', 'https://EXAMPLE.COM/Docs'],
      ['  https://antumi.app/zh/指南  ', 'https://antumi.app/zh/指南'],
      ['https://[::1]:8080/path', 'https://[::1]:8080/path'],
      ['Obsidian://open?vault=notes&file=Today', 'obsidian://open?vault=notes&file=Today']
    ]
    for (const [input, expected] of cases) {
      expect(safeMarkdownLink(input)).toBe(expected)
    }
  })

  it('keeps every other scheme, relative paths and hostless URLs as text', () => {
    for (const bad of [
      '',
      'javascript:alert(1)',
      'java\tscript:alert(1)',
      '&#106;avascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'tel:10086',
      'mailto:user@example.com',
      'file:///etc/passwd',
      'intent://scan/#Intent;scheme=zxing;end',
      'antumi://pair?p=secret',
      '//evil.example/path',
      './README.md',
      'https://',
      'https:///path',
      'https://\\evil.example',
      'https://example.com/\nfoo'
    ]) {
      expect(safeMarkdownLink(bad)).toBeNull()
    }
  })
})
