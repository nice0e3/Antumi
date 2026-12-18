import { describe, expect, it } from 'vitest'
import { elementFailure } from './element-failure'

// Playwright's own words, for a button under a layui shade and for a ref from an old snapshot.
const SHADED = `locator.click: Timeout 3000ms exceeded.
Call log:
  - waiting for locator('aria-ref=e2')
    - locator resolved to <button>Go</button>
  - attempting click action
    2 × waiting for element to be visible, enabled and stable
      - element is visible, enabled and stable
      - scrolling into view if needed
      - done scrolling
      - <div class="layui-layer-shade"></div> intercepts pointer events
    - retrying click action`

const STALE = `locator.click: Timeout 3000ms exceeded.
Call log:
  - waiting for locator('aria-ref=e99')`

function stuck(line: string): string {
  return `locator.click: Timeout 10000ms exceeded.
Call log:
  - waiting for locator('aria-ref=e5')
    - locator resolved to <button disabled>Save</button>
  - attempting click action
    - waiting for element to be visible, enabled and stable
      - ${line}
    - retrying click action`
}

function why(message: string): string {
  const failure = elementFailure(message)
  return failure?.kind === 'blocked' ? failure.why : `not blocked: ${JSON.stringify(failure)}`
}

describe('elementFailure', () => {
  it('names what covers an element it found', () => {
    expect(why(SHADED)).toContain('被 <div class="layui-layer-shade"></div> 挡住')
  })

  it('still calls a ref that resolved to nothing missing', () => {
    expect(elementFailure(STALE)).toEqual({ kind: 'missing' })
  })

  it('says why an element it found would not take the action', () => {
    expect(why(stuck('element is not visible'))).toContain('不可见')
    expect(why(stuck('element is not enabled'))).toContain('不可用')
    expect(why(stuck('element is not stable'))).toContain('一直在动')
  })

  it('falls back to the last line that says something, clipped', () => {
    expect(why(stuck('element is outside of the viewport'))).toContain('不可见')
    expect(why(stuck(`${'<p>'.repeat(60)} whatever happened`))).toMatch(/^<p>.*…$/)
    expect(why(`locator.fill: Error: Element is not an <input>, <textarea> or [contenteditable] element
Call log:
  - waiting for locator('aria-ref=e3')
    - locator resolved to <div>x</div>`)).toBe('Error: Element is not an <input>, <textarea> or [contenteditable] element')
  })

  it('clips a long blocker', () => {
    expect(why(stuck(`<div class="${'x'.repeat(300)}"></div> intercepts pointer events`))).toMatch(/^被 <div class="x+… 挡住/)
  })

  it('leaves errors about anything else alone', () => {
    expect(elementFailure('Target page, context or browser has been closed')).toBeNull()
  })
})
