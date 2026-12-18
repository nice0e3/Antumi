import { describe, expect, it } from 'vitest'
// The window.open policy the ArkTS page applies; kept in plain TypeScript so it runs here.
import { externalUrlAllowed } from '../../entry/src/main/ets/host/ExternalLink'

describe('externalUrlAllowed', () => {
  it('lets a web page or a note reach the browser-like app that owns it', () => {
    expect(externalUrlAllowed('https://github.com/antumi/pr/1')).toBe(true)
    expect(externalUrlAllowed('http://127.0.0.1:5173/')).toBe(true)
    expect(externalUrlAllowed('obsidian://open?vault=notes&file=plan')).toBe(true)
  })

  it('refuses a scheme that could run code or reach a local file', () => {
    expect(externalUrlAllowed('javascript:alert(1)')).toBe(false)
    expect(externalUrlAllowed('file:///home/me/.ssh/id_rsa')).toBe(false)
    expect(externalUrlAllowed('mailto:someone@example.com')).toBe(false)
  })
})
