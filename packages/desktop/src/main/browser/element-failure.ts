// Why an action on a ref failed, read from Playwright's error. Every timeout's call log says
// "waiting for", so only "locator resolved to" tells a ref that is gone from an element that was
// found but could not be acted on, which a fresh snapshot will not fix.
export type ElementFailure = { kind: 'missing' } | { kind: 'blocked'; why: string }

const ELEMENT_ERROR = /aria-ref|not found|resolved to|no element|strict mode|waiting for/i
// Long enough for a tag and its class, short enough not to bury the advice.
const MAX_SNIPPET = 120
// Lines that say what Playwright is doing next rather than what stopped it.
const PROGRESS = /^(retrying|waiting for|attempting|scrolling into view|done scrolling|locator resolved to|element is visible)/i

// Null when the error is not about the element at all.
export function elementFailure(message: string): ElementFailure | null {
  if (!ELEMENT_ERROR.test(message)) return null
  if (!/locator resolved to/i.test(message)) return { kind: 'missing' }
  return { kind: 'blocked', why: blockedWhy(message) }
}

export function blockedMessage(ref: string, why: string): string {
  return `ref ${ref} 找到了，但操作不了：${why}`
}

function blockedWhy(message: string): string {
  const [head = '', ...rest] = message.split('\n')
  const log = rest.map((line) => line.trim().replace(/^-\s*/, '').replace(/^\d+\s*×\s*/, '')).filter(Boolean)
  for (const line of [...log].reverse()) {
    const blocker = /^(.*) intercepts pointer events/.exec(line)?.[1]
    if (blocker) return `被 ${clip(blocker)} 挡住了，多半是弹窗或遮罩。先关掉它（或 browser_press Escape）再试`
    if (/element is not visible|outside of the viewport/i.test(line)) return '元素不可见，可能要先滚动到它或展开它所在的菜单、折叠区'
    if (/element is (not enabled|not editable|disabled)/i.test(line)) return '元素不可用（被禁用或只读），先看看页面要先满足什么条件'
    if (/element is not stable/i.test(line)) return '元素一直在动（动画或还在加载），等它停下再试'
  }
  const last = [...log].reverse().find((line) => !PROGRESS.test(line) && line !== 'Call log:')
  // A non-timeout error says what went wrong on its first line.
  const reason = /Timeout \d+ms exceeded/i.test(head) ? last : head.replace(/^[\w.]+:\s*/, '')
  return clip(reason || head)
}

function clip(text: string): string {
  return text.length > MAX_SNIPPET ? `${text.slice(0, MAX_SNIPPET)}…` : text
}
