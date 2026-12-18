import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRpcClient, Discussion, DiscussionPost, type RpcConnection } from '@antumi/protocol'

// Minimal in-memory DOM so React 19's real createRoot reconciler, React.memo,
// useSyncExternalStore, refs, and DOM events run in Vitest's node environment.
const domEnv = vi.hoisted(() => {
  type Listener = (event: FakeEvent) => void

  class FakeEvent {
    type: string
    bubbles: boolean
    cancelable: boolean
    defaultPrevented = false
    target: FakeNode | null = null
    currentTarget: FakeNode | null = null
    propagationStopped = false
    constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean }) {
      this.type = type
      this.bubbles = init?.bubbles ?? false
      this.cancelable = init?.cancelable ?? false
    }
    preventDefault() {
      if (this.cancelable) this.defaultPrevented = true
    }
    stopPropagation() {
      this.propagationStopped = true
    }
    stopImmediatePropagation() {
      this.propagationStopped = true
    }
  }

  class FakeNode {
    nodeType: number
    nodeName: string
    parentNode: FakeNode | null = null
    childNodes: FakeNode[] = []
    ownerDocument: FakeDocument | null = null
    private captureListeners = new Map<string, Set<Listener>>()
    private bubbleListeners = new Map<string, Set<Listener>>()

    constructor(nodeType: number, nodeName: string, ownerDocument: FakeDocument | null) {
      this.nodeType = nodeType
      this.nodeName = nodeName
      this.ownerDocument = ownerDocument
    }

    get firstChild(): FakeNode | null { return this.childNodes[0] ?? null }
    get lastChild(): FakeNode | null { return this.childNodes[this.childNodes.length - 1] ?? null }
    get nextSibling(): FakeNode | null {
      if (!this.parentNode) return null
      const index = this.parentNode.childNodes.indexOf(this)
      return index >= 0 ? this.parentNode.childNodes[index + 1] ?? null : null
    }
    get previousSibling(): FakeNode | null {
      if (!this.parentNode) return null
      const index = this.parentNode.childNodes.indexOf(this)
      return index > 0 ? this.parentNode.childNodes[index - 1] ?? null : null
    }
    get parentElement(): FakeElement | null {
      return this.parentNode instanceof FakeElement ? this.parentNode : null
    }
    get isConnected(): boolean {
      let cursor: FakeNode | null = this
      while (cursor) {
        if (cursor === this.ownerDocument) return true
        cursor = cursor.parentNode
      }
      return false
    }
    get textContent(): string {
      return this.childNodes.map((child) => child.textContent).join('')
    }
    set textContent(value: string) {
      for (const child of this.childNodes) child.parentNode = null
      this.childNodes = value ? [new FakeText(value, this.ownerDocument)] : []
      for (const child of this.childNodes) child.parentNode = this
    }

    appendChild<T extends FakeNode>(child: T): T {
      return this.insertBefore(child, null)
    }

    insertBefore<T extends FakeNode>(child: T, before: FakeNode | null): T {
      if (child.nodeType === 11) {
        for (const item of [...child.childNodes]) this.insertBefore(item, before)
        return child
      }
      if (child.parentNode) child.parentNode.removeChild(child)
      const index = before ? this.childNodes.indexOf(before) : -1
      if (index >= 0) this.childNodes.splice(index, 0, child)
      else this.childNodes.push(child)
      child.parentNode = this
      return child
    }

    removeChild<T extends FakeNode>(child: T): T {
      const index = this.childNodes.indexOf(child)
      if (index >= 0) {
        this.childNodes.splice(index, 1)
        child.parentNode = null
      }
      return child
    }

    contains(other: FakeNode | null): boolean {
      let cursor = other
      while (cursor) {
        if (cursor === this) return true
        cursor = cursor.parentNode
      }
      return false
    }

    addEventListener(type: string, listener: Listener, options?: boolean | { capture?: boolean }) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
      const map = capture ? this.captureListeners : this.bubbleListeners
      let bucket = map.get(type)
      if (!bucket) {
        bucket = new Set()
        map.set(type, bucket)
      }
      bucket.add(listener)
    }

    removeEventListener(type: string, listener: Listener, options?: boolean | { capture?: boolean }) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
      const map = capture ? this.captureListeners : this.bubbleListeners
      map.get(type)?.delete(listener)
    }

    dispatchEvent(event: FakeEvent): boolean {
      event.target = this
      const path: FakeNode[] = []
      let cursor: FakeNode | null = this
      while (cursor) {
        path.push(cursor)
        cursor = cursor.parentNode
      }
      // Capture phase (outermost -> target).
      for (let i = path.length - 1; i >= 0; i--) {
        if (event.propagationStopped) break
        const node = path[i]!
        event.currentTarget = node
        const bucket = node.captureListeners.get(event.type)
        if (bucket) for (const listener of [...bucket]) listener(event)
      }
      // Bubble phase (target -> outermost when bubbles is true).
      const end = event.bubbles ? path.length : 1
      for (let i = 0; i < end; i++) {
        if (event.propagationStopped) break
        const node = path[i]!
        event.currentTarget = node
        const bucket = node.bubbleListeners.get(event.type)
        if (bucket) for (const listener of [...bucket]) listener(event)
      }
      return !event.defaultPrevented
    }
  }

  class FakeText extends FakeNode {
    private data: string
    constructor(data: string, ownerDocument: FakeDocument | null) {
      super(3, '#text', ownerDocument)
      this.data = data
    }
    get nodeValue(): string { return this.data }
    set nodeValue(value: string) { this.data = String(value) }
    override get textContent(): string { return this.data }
    override set textContent(value: string) { this.data = String(value) }
  }

  class FakeComment extends FakeNode {
    data: string
    constructor(data: string, ownerDocument: FakeDocument | null) {
      super(8, '#comment', ownerDocument)
      this.data = data
    }
    override get textContent(): string { return '' }
  }

  class FakeFragment extends FakeNode {
    constructor(ownerDocument: FakeDocument | null) {
      super(11, '#document-fragment', ownerDocument)
    }
  }

  function matchesSimpleSelector(element: FakeElement, selector: string): boolean {
    const trimmed = selector.trim()
    if (!trimmed) return false
    const tagMatch = /^[a-zA-Z0-9-]+/.exec(trimmed)
    if (tagMatch && element.tagName !== tagMatch[0].toUpperCase()) return false
    for (const match of trimmed.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
      const classes = element.className.split(/\s+/).filter(Boolean)
      if (!classes.includes(match[1]!)) return false
    }
    for (const match of trimmed.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)) {
      const attr = match[1]!
      const expected = match[2]
      if (!element.hasAttribute(attr)) return false
      if (expected !== undefined && element.getAttribute(attr) !== expected) return false
    }
    return true
  }

  class FakeElement extends FakeNode {
    tagName: string
    namespaceURI: string
    attributes = new Map<string, string>()
    style: Record<string, string> = {}
    scrollTop = 0
    scrollHeight = 0
    clientHeight = 0
    selectionStart = 0
    selectionEnd = 0
    private _value = ''
    private _defaultValue = ''
    focused = 0

    constructor(tagName: string, ownerDocument: FakeDocument | null, namespaceURI = 'http://www.w3.org/1999/xhtml') {
      super(1, tagName.toUpperCase(), ownerDocument)
      this.tagName = tagName.toUpperCase()
      this.namespaceURI = namespaceURI
      // Keep style.setProperty / removeProperty compatible with React CSS custom properties.
      Object.defineProperty(this.style, 'setProperty', {
        value: (name: string, value: string) => { this.style[name] = value },
        enumerable: false
      })
      Object.defineProperty(this.style, 'removeProperty', {
        value: (name: string) => { delete this.style[name] },
        enumerable: false
      })
    }

    get value(): string { return this._value }
    set value(next: string) { this._value = String(next) }
    get defaultValue(): string { return this._defaultValue }
    set defaultValue(next: string) { this._defaultValue = String(next); this._value = String(next) }
    get className(): string { return this.attributes.get('class') ?? '' }
    set className(value: string) { this.attributes.set('class', value) }
    get disabled(): boolean { return this.hasAttribute('disabled') }
    set disabled(value: boolean) {
      if (value) this.attributes.set('disabled', '')
      else this.attributes.delete('disabled')
    }
    get hidden(): boolean { return this.hasAttribute('hidden') }
    set hidden(value: boolean) {
      if (value) this.attributes.set('hidden', '')
      else this.attributes.delete('hidden')
    }

    setAttribute(name: string, value: string) {
      this.attributes.set(name.toLowerCase(), String(value))
    }
    setAttributeNS(_ns: string | null, name: string, value: string) {
      this.attributes.set(name.toLowerCase(), String(value))
    }
    removeAttribute(name: string) {
      this.attributes.delete(name.toLowerCase())
    }
    getAttribute(name: string): string | null {
      return this.attributes.get(name.toLowerCase()) ?? null
    }
    hasAttribute(name: string): boolean {
      return this.attributes.has(name.toLowerCase())
    }
    focus() {
      this.focused += 1
      if (this.ownerDocument) this.ownerDocument.activeElement = this
    }
    setSelectionRange(start: number, end: number) {
      this.selectionStart = start
      this.selectionEnd = end
    }
    scrollIntoView() {}
    getClientRects() { return [{ width: 100, height: 100 }] }
    click() {
      if (this.disabled) return
      this.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }))
    }
    closest(selector: string): FakeElement | null {
      let cursor: FakeNode | null = this
      while (cursor instanceof FakeElement) {
        const current: FakeElement = cursor
        if (selector.split(',').some((part) => matchesSimpleSelector(current, part))) return current
        cursor = current.parentNode
      }
      return null
    }
    querySelectorAll(selector: string): FakeElement[] {
      const selectors = selector.split(',').map((each) => each.trim().split(/\s+/).filter(Boolean))
      const matchesChain = (element: FakeElement, chain: string[]): boolean => {
        if (!matchesSimpleSelector(element, chain[chain.length - 1]!)) return false
        let cursor: FakeNode | null = element.parentNode
        for (let i = chain.length - 2; i >= 0; i--) {
          while (cursor && !(cursor instanceof FakeElement && matchesSimpleSelector(cursor, chain[i]!))) {
            cursor = cursor.parentNode
          }
          if (!cursor) return false
          cursor = cursor.parentNode
        }
        return true
      }
      const result: FakeElement[] = []
      const walk = (node: FakeNode) => {
        for (const child of node.childNodes) {
          if (child instanceof FakeElement) {
            if (selectors.some((chain) => matchesChain(child, chain))) result.push(child)
            walk(child)
          }
        }
      }
      walk(this)
      return result
    }
    querySelector(selector: string): FakeElement | null {
      return this.querySelectorAll(selector)[0] ?? null
    }
  }

  class FakeTextAreaElement extends FakeElement {
    constructor(ownerDocument: FakeDocument | null) {
      super('textarea', ownerDocument)
    }
    override get value(): string { return super.value }
    override set value(next: string) { super.value = next }
  }

  class FakeIFrameElement extends FakeElement {
    constructor(ownerDocument: FakeDocument | null) {
      super('iframe', ownerDocument)
    }
  }

  class FakeDocument extends FakeNode {
    compatMode = 'CSS1Compat'
    oninput = null
    onchange = null
    documentElement: FakeElement
    body: FakeElement
    head: FakeElement
    activeElement: FakeElement | null = null
    defaultView: Record<string, unknown> | null = null
    visibilityState = 'visible'

    constructor() {
      super(9, '#document', null)
      this.ownerDocument = this
      this.documentElement = new FakeElement('html', this)
      this.head = new FakeElement('head', this)
      this.body = new FakeElement('body', this)
      this.appendChild(this.documentElement)
      this.documentElement.appendChild(this.head)
      this.documentElement.appendChild(this.body)
    }

    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'textarea' ? new FakeTextAreaElement(this) : new FakeElement(tag, this)
    }
    createElementNS(ns: string, tag: string): FakeElement {
      return new FakeElement(tag, this, ns)
    }
    createTextNode(text: string): FakeText {
      return new FakeText(text, this)
    }
    createComment(text: string): FakeComment {
      return new FakeComment(text, this)
    }
    createDocumentFragment(): FakeFragment {
      return new FakeFragment(this)
    }
  }

  const fakeDocument = new FakeDocument()
  const windowListeners = new Map<string, Set<Listener>>()
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  const fakeWindow = {
    document: fakeDocument,
    navigator: { userAgent: 'Mac', platform: 'MacIntel' },
    antumi: undefined,
    matchMedia,
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLTextAreaElement: FakeTextAreaElement,
    HTMLIFrameElement: FakeIFrameElement,
    Event: FakeEvent,
    requestAnimationFrame: (callback: () => void) => { callback(); return 1 },
    cancelAnimationFrame: () => {},
    setTimeout,
    clearTimeout,
    addEventListener: (type: string, listener: Listener) => {
      let bucket = windowListeners.get(type)
      if (!bucket) { bucket = new Set(); windowListeners.set(type, bucket) }
      bucket.add(listener)
    },
    removeEventListener: (type: string, listener: Listener) => {
      windowListeners.get(type)?.delete(listener)
    }
  }
  fakeDocument.defaultView = fakeWindow

  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('window', fakeWindow)
  vi.stubGlobal('document', fakeDocument)
  vi.stubGlobal('Node', FakeNode)
  vi.stubGlobal('Element', FakeElement)
  vi.stubGlobal('HTMLElement', FakeElement)
  vi.stubGlobal('HTMLTextAreaElement', FakeTextAreaElement)
  vi.stubGlobal('HTMLIFrameElement', FakeIFrameElement)
  vi.stubGlobal('Event', FakeEvent)
  vi.stubGlobal('matchMedia', matchMedia)
  vi.stubGlobal('navigator', fakeWindow.navigator)
  vi.stubGlobal('requestAnimationFrame', fakeWindow.requestAnimationFrame)
  vi.stubGlobal('cancelAnimationFrame', fakeWindow.cancelAnimationFrame)

  const markdownCalls: string[] = []
  const memberMarkCalls: string[] = []
  const copyButtonCalls: string[] = []
  return { FakeEvent, FakeElement, FakeTextAreaElement, fakeDocument, markdownCalls, memberMarkCalls, copyButtonCalls }
})

// Spy inside real ChatMarkdown and Post children without wrapping ChatMarkdown/Post's React.memo.
vi.mock('react-markdown', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-markdown')>()
  return {
    ...actual,
    default: (props: Parameters<typeof actual.default>[0]) => {
      domEnv.markdownCalls.push(typeof props.children === 'string' ? props.children : '')
      return actual.default(props)
    }
  }
})

vi.mock('./DiscussionMemberMark', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./DiscussionMemberMark')>()
  return {
    ...actual,
    DiscussionMemberMark: (props: Parameters<typeof actual.DiscussionMemberMark>[0]) => {
      domEnv.memberMarkCalls.push(props.member.agent)
      return actual.DiscussionMemberMark(props)
    }
  }
})

vi.mock('./CopyButton', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./CopyButton')>()
  return {
    ...actual,
    CopyButton: (props: Parameters<typeof actual.CopyButton>[0]) => {
      domEnv.copyButtonCalls.push(props.text)
      return actual.CopyButton(props)
    }
  }
})

import { useCore } from '../core-store'
import { discussionComposerDraft, EMPTY_DISCUSSION_DRAFT, saveDiscussionComposerDraft } from '../discussion-composer-drafts'
import { receiveDiscussionPosts, useDiscussionPosts } from '../discussions'
import { setLocale, t } from '../i18n'
import { DEFAULT_PREFERENCES, setPreference, usePreferences } from '../preferences'
import { DiscussionView } from './DiscussionView'

const uuid = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const DISC_1 = uuid(1)
const DISC_2 = uuid(2)
const MEMBER_1 = uuid(11)
const MEMBER_2 = uuid(12)
const MEMBER_3 = uuid(13)

function makeDiscussion(id: string, patch: Partial<Discussion> = {}): Discussion {
  return Discussion.parse({
    id,
    title: id === DISC_1 ? '多轮性能优化群聊' : '第二个群聊',
    topic: '探讨如何消除群聊多轮对话后的输入卡顿',
    projectPaths: ['/repo'],
    members: [
      { id: MEMBER_1, name: '甲', agent: 'claude', model: 'claude-sonnet', effort: null, role: '架构师', status: 'idle', conversationId: uuid(101), position: 0 },
      { id: MEMBER_2, name: '乙', agent: 'codex', model: 'gpt-5', effort: 'low', role: '性能专家', status: 'idle', conversationId: uuid(102), position: 1 },
      { id: MEMBER_3, name: '丙', agent: 'gemini', model: 'gemini-2.5', effort: null, role: '评审员', status: 'idle', conversationId: uuid(103), position: 2 }
    ],
    chairId: MEMBER_1,
    anonymous: false,
    state: 'done',
    step: 'summary',
    round: 6,
    lastRound: 6,
    maxRounds: 5,
    pinnedAt: null,
    createdAt: 1,
    updatedAt: 2,
    ...patch
  })
}

function makeMultiRoundPosts(discussionId: string, rounds = 6): DiscussionPost[] {
  const members = [MEMBER_1, MEMBER_2, MEMBER_3]
  const posts: DiscussionPost[] = []
  let seq = 1
  for (let round = 1; round <= rounds; round++) {
    for (let i = 0; i < members.length; i++) {
      posts.push(DiscussionPost.parse({
        id: uuid(1000 + seq),
        discussionId,
        sequence: seq,
        round,
        memberId: members[i],
        kind: round === 1 ? 'opening' : 'rebuttal',
        text: `第 ${round} 轮发言（成员 ${i + 1}）：\n\n\`\`\`ts\nconst round${round}_${i} = ${seq}\n\`\`\``,
        mentions: [],
        state: 'done',
        error: null,
        createdAt: seq * 1000,
        updatedAt: seq * 1000
      }))
      seq++
    }
  }
  posts.push(DiscussionPost.parse({
    id: uuid(2000),
    discussionId,
    sequence: seq,
    round: rounds,
    memberId: MEMBER_1,
    kind: 'summary',
    text: '## 最终总结\n\n输入区拆离并 memo 历史消息。',
    mentions: [],
    state: 'done',
    error: null,
    createdAt: seq * 1000,
    updatedAt: seq * 1000
  }))
  return posts
}

function makeConnection(
  onCall: (method: string, params: unknown) => Promise<unknown> | unknown = () => null
): RpcConnection {
  const client = createRpcClient((raw) => {
    const request: unknown = JSON.parse(raw)
    if (!request || typeof request !== 'object' || !('id' in request) || !('method' in request)) return
    const id = Reflect.get(request, 'id')
    const method = Reflect.get(request, 'method')
    const params = Reflect.get(request, 'params')
    if (typeof method !== 'string') return
    void Promise.resolve(onCall(method, params)).then((result) => {
      client.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })
  })
  return {
    ...client,
    features: ['discussion-topics', 'discussion-attachments', 'discussion-formats'],
    close() {},
    closed: Promise.resolve()
  }
}

function setTextAreaValue(textarea: HTMLTextAreaElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')
  descriptor?.set?.call(textarea, value)
  textarea.selectionStart = value.length
  textarea.selectionEnd = value.length
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
}

let container: HTMLElement | null = null
let root: Root | null = null

function mount(element: ReturnType<typeof createElement>) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root?.render(element)
  })
  return container
}

beforeEach(() => {
  domEnv.markdownCalls.length = 0
  domEnv.memberMarkCalls.length = 0
  domEnv.copyButtonCalls.length = 0
  setLocale('zh-CN')
  usePreferences.setState(DEFAULT_PREFERENCES, true)
  useDiscussionPosts.setState({}, true)
  saveDiscussionComposerDraft(DISC_1, EMPTY_DISCUSSION_DRAFT)
  saveDiscussionComposerDraft(DISC_2, EMPTY_DISCUSSION_DRAFT)
  useCore.setState({
    ...useCore.getInitialState(),
    rpc: makeConnection(),
    discussions: {
      [DISC_1]: makeDiscussion(DISC_1),
      [DISC_2]: makeDiscussion(DISC_2)
    }
  }, true)
})

afterEach(() => {
  if (root) {
    act(() => { root?.unmount() })
    root = null
  }
  if (container && container.parentNode) {
    container.parentNode.removeChild(container)
    container = null
  }
  saveDiscussionComposerDraft(DISC_1, EMPTY_DISCUSSION_DRAFT)
  saveDiscussionComposerDraft(DISC_2, EMPTY_DISCUSSION_DRAFT)
})

describe('DiscussionView typing performance and reactivity', () => {
  it('keeps historical Post and ChatMarkdown render counts unchanged across keystrokes in a 6-round discussion', () => {
    const posts = makeMultiRoundPosts(DISC_1, 6)
    useDiscussionPosts.setState({ [DISC_1]: posts }, true)
    const host = mount(createElement(DiscussionView, { id: DISC_1 }))

    // Initial mount renders opening topic + 18 round posts + 1 summary = 20 ChatMarkdown instances
    // and 38 CopyButton instances (20 post copy buttons + 18 fenced code block copy buttons).
    const initialMarkdownCount = domEnv.markdownCalls.length
    const initialCopyCount = domEnv.copyButtonCalls.length
    const initialMemberMarkCount = domEnv.memberMarkCalls.length
    expect(initialMarkdownCount).toBe(20)
    expect(initialCopyCount).toBe(38)
    expect(initialMemberMarkCount).toBeGreaterThan(20)

    const textarea = host.querySelector('textarea')
    if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('Expected composer textarea')

    // Type 10 consecutive keystrokes.
    let typed = ''
    for (const ch of '连续输入十个字测试卡') {
      typed += ch
      act(() => {
        setTextAreaValue(textarea, typed)
      })
    }

    expect(textarea.value).toBe('连续输入十个字测试卡')
    expect(discussionComposerDraft(DISC_1).text).toBe('连续输入十个字测试卡')
    expect(domEnv.markdownCalls.length).toBe(initialMarkdownCount)
    expect(domEnv.copyButtonCalls.length).toBe(initialCopyCount)
    expect(domEnv.memberMarkCalls.length).toBe(initialMemberMarkCount)
  })

  it('switches between continue-discussion and new-topic modes without re-rendering history', () => {
    const posts = makeMultiRoundPosts(DISC_1, 3)
    useDiscussionPosts.setState({ [DISC_1]: posts }, true)
    const host = mount(createElement(DiscussionView, { id: DISC_1 }))

    const initialMarkdownCount = domEnv.markdownCalls.length
    const initialCopyCount = domEnv.copyButtonCalls.length
    const radios = host.querySelectorAll('button[role="radio"]')
    const textarea = host.querySelector('textarea')
    expect(radios).toHaveLength(2)
    const secondRadio = radios[1]
    if (!(secondRadio instanceof HTMLElement) || !(textarea instanceof domEnv.FakeTextAreaElement)) {
      throw new Error('Expected mode radio button and composer textarea')
    }

    act(() => { secondRadio.click() })
    expect(secondRadio.getAttribute('aria-checked')).toBe('true')
    expect(discussionComposerDraft(DISC_1).asTopic).toBe(true)
    expect(textarea.focused).toBe(1)
    expect(domEnv.markdownCalls.length).toBe(initialMarkdownCount)
    expect(domEnv.copyButtonCalls.length).toBe(initialCopyCount)
  })

  it('keeps review and research format histories memoized while typing', () => {
    for (const format of ['review', 'research'] as const) {
      domEnv.markdownCalls.length = 0
      domEnv.copyButtonCalls.length = 0
      const discussion = makeDiscussion(DISC_1, { format, state: 'done', step: 'summary', round: 3, lastRound: 3 })
      const formatPosts: DiscussionPost[] = [
        DiscussionPost.parse({
          id: uuid(5001), discussionId: DISC_1, sequence: 1, round: 1, memberId: MEMBER_1,
          kind: 'opening', stage: format === 'review' ? 'draft' : 'split', version: format === 'review' ? 1 : null,
          text: '# 第一阶段内容\n\n```ts\nexport const ok = true\n```', mentions: [], state: 'done', error: null, createdAt: 1, updatedAt: 1
        }),
        DiscussionPost.parse({
          id: uuid(5002), discussionId: DISC_1, sequence: 2, round: 2, memberId: MEMBER_2,
          kind: 'rebuttal', stage: format === 'review' ? 'review' : 'research', version: format === 'review' ? 1 : null,
          verdict: format === 'review' ? 'pass' : null,
          text: '第二阶段审阅意见 A', mentions: [], state: 'done', error: null, createdAt: 2, updatedAt: 2
        }),
        DiscussionPost.parse({
          id: uuid(5003), discussionId: DISC_1, sequence: 3, round: 2, memberId: MEMBER_3,
          kind: 'rebuttal', stage: format === 'review' ? 'review' : 'research', version: format === 'review' ? 1 : null,
          verdict: format === 'review' ? 'pass' : null,
          text: '第二阶段审阅意见 B', mentions: [], state: 'done', error: null, createdAt: 3, updatedAt: 3
        }),
        DiscussionPost.parse({
          id: uuid(5004), discussionId: DISC_1, sequence: 4, round: 3, memberId: MEMBER_1,
          kind: 'summary', stage: 'final', version: format === 'review' ? 1 : null,
          verdict: format === 'review' ? 'pass' : null,
          text: '终稿与汇总结论', mentions: [], state: 'done', error: null, createdAt: 4, updatedAt: 4
        })
      ]
      useCore.setState({ discussions: { ...useCore.getState().discussions, [DISC_1]: discussion } })
      useDiscussionPosts.setState({ [DISC_1]: formatPosts }, true)
      saveDiscussionComposerDraft(DISC_1, EMPTY_DISCUSSION_DRAFT)

      const host = mount(createElement(DiscussionView, { id: DISC_1 }))
      const initialMarkdown = domEnv.markdownCalls.length
      const initialCopy = domEnv.copyButtonCalls.length
      expect(initialMarkdown).toBe(5)

      const textarea = host.querySelector('textarea')
      if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('Expected composer textarea')
      act(() => { setTextAreaValue(textarea, '补充提问') })
      expect(discussionComposerDraft(DISC_1).text).toBe('补充提问')
      expect(domEnv.markdownCalls.length).toBe(initialMarkdown)
      expect(domEnv.copyButtonCalls.length).toBe(initialCopy)

      act(() => { root?.unmount() })
      root = null
      if (container?.parentNode) container.parentNode.removeChild(container)
      container = null
    }
  })

  it('shows a free chat as one stream, a skip as one faint line, with no new-topic mode and only stop', () => {
    const discussion = makeDiscussion(DISC_1, { format: 'free', state: 'running', step: 'round', round: 1, lastRound: 1 })
    const answer = (sequence: number, memberId: string, patch: Record<string, unknown> = {}) => DiscussionPost.parse({
      id: uuid(6000 + sequence), discussionId: DISC_1, sequence, round: 1, memberId, kind: 'rebuttal',
      text: `回答 ${sequence}`, mentions: [], state: 'done', error: null, createdAt: sequence, updatedAt: sequence, ...patch
    })
    useCore.setState({ discussions: { ...useCore.getState().discussions, [DISC_1]: discussion } })
    useDiscussionPosts.setState({ [DISC_1]: [answer(1, MEMBER_2), answer(2, MEMBER_3, { text: '[跳过]', skipped: true }), answer(3, MEMBER_1, { state: 'pending', text: '' })] }, true)
    const host = mount(createElement(DiscussionView, { id: DISC_1 }))
    const text = host.textContent ?? ''
    expect(text).toContain('自由模式')
    expect(text).toContain('丙 跳过')
    expect(text).not.toContain('[跳过]')
    expect(text).not.toContain('第 1 轮')
    expect(host.querySelectorAll('button[role="radio"]')).toHaveLength(0)
    const actions = [...host.querySelectorAll('.toolbar .discussion-action')].map((button) => button.textContent)
    expect(actions).toContain('停止')
    expect(actions).not.toContain('总结一下')
    expect(actions).not.toContain('暂停')
  })

  it('re-renders only new or changed posts while keeping earlier historical posts memoized', () => {
    const posts = makeMultiRoundPosts(DISC_1, 5)
    useDiscussionPosts.setState({ [DISC_1]: posts }, true)
    mount(createElement(DiscussionView, { id: DISC_1 }))

    const initialMarkdownCount = domEnv.markdownCalls.length
    const initialCopyCount = domEnv.copyButtonCalls.length
    expect(initialMarkdownCount).toBe(17) // 1 topic + 15 round posts + 1 summary

    // Incoming pending post from member 2.
    const pendingPost = DiscussionPost.parse({
      id: uuid(3001),
      discussionId: DISC_1,
      sequence: 17,
      round: 6,
      memberId: MEMBER_2,
      kind: 'rebuttal',
      text: '',
      mentions: [],
      state: 'pending',
      error: null,
      createdAt: 20_000,
      updatedAt: 20_000
    })
    act(() => { receiveDiscussionPosts(DISC_1, [pendingPost]) })
    expect(domEnv.markdownCalls.length).toBe(initialMarkdownCount)
    expect(domEnv.copyButtonCalls.length).toBe(initialCopyCount)

    // That pending post finishes with Markdown content: only this single post renders ChatMarkdown.
    const finishedPost: DiscussionPost = { ...pendingPost, state: 'done', text: '第 6 轮最新补充结论', updatedAt: 21_000 }
    act(() => { receiveDiscussionPosts(DISC_1, [finishedPost]) })
    expect(domEnv.markdownCalls.length).toBe(initialMarkdownCount + 1)
    expect(domEnv.markdownCalls.at(-1)).toBe('第 6 轮最新补充结论')
    expect(domEnv.copyButtonCalls.length).toBe(initialCopyCount + 1)
  })

  it('shows the model and effort from each reply, with the member model for older posts', () => {
    const posts = makeMultiRoundPosts(DISC_1, 2).filter((post) => post.memberId === MEMBER_2)
    useDiscussionPosts.setState({ [DISC_1]: [posts[0]!, { ...posts[1]!, modelSettings: { model: 'gpt-6', effort: 'high' } }] }, true)
    const host = mount(createElement(DiscussionView, { id: DISC_1 }))
    const [first, second] = [...host.querySelectorAll('.discussion-msg-head')].map((head) => head.textContent)
    expect(first).toContain('gpt-5')
    expect(first).toContain(t('ChatOptionsBar.low'))
    expect(second).toContain('gpt-6')
    expect(second).toContain(t('ChatOptionsBar.high'))
    expect(second).not.toContain('gpt-5')
  })

  it.each([
    ['pending', undefined, 'gpt-5', 'low'],
    ['failed', undefined, 'gpt-5', 'low'],
    ['done', { model: null, effort: 'high' }, 'gpt-5', 'high'],
    ['done', { model: null, effort: null }, 'gpt-5', 'low'],
    // A model switched to one without levels: the member's saved level no longer applies.
    ['done', { model: 'gpt-6', effort: null }, 'gpt-6', null]
  ] as const)('falls back to the member settings for a %s post with %j', (state, modelSettings, model, effort) => {
    const post = makeMultiRoundPosts(DISC_1, 1).find((item) => item.memberId === MEMBER_2)!
    useDiscussionPosts.setState({ [DISC_1]: [{ ...post, state, modelSettings }] }, true)
    const host = mount(createElement(DiscussionView, { id: DISC_1 }))
    const head = host.querySelector('.discussion-msg-head')!.textContent
    expect(head).toContain(model)
    if (effort) expect(head).toContain(t(`ChatOptionsBar.${effort}`))
    else expect(head).not.toContain(t('ChatOptionsBar.low'))
  })

  it('still updates on member awaiting status, side-by-side preference, markdown theme, and locale switches', () => {
    const posts = makeMultiRoundPosts(DISC_1, 2)
    const pending = DiscussionPost.parse({
      id: uuid(3002),
      discussionId: DISC_1,
      sequence: 8,
      round: 3,
      memberId: MEMBER_2,
      kind: 'rebuttal',
      text: '',
      mentions: [],
      state: 'pending',
      error: null,
      createdAt: 20_000,
      updatedAt: 20_000
    })
    useDiscussionPosts.setState({ [DISC_1]: [...posts, pending] }, true)
    const host = mount(createElement(DiscussionView, { id: DISC_1 }))
    const baselineMarkdown = domEnv.markdownCalls.length

    // 1. Member status transitions to awaiting -> PendingPost updates without re-parsing historical Markdown.
    const current = useCore.getState().discussions[DISC_1]!
    act(() => {
      useCore.setState({
        discussions: {
          ...useCore.getState().discussions,
          [DISC_1]: {
            ...current,
            state: 'running',
            members: current.members.map((member) => member.id === MEMBER_2 ? { ...member, status: 'awaiting' } : member)
          }
        }
      })
    })
    expect(host.textContent).toContain(t('DiscussionView.awaitingBelow'))
    expect(domEnv.markdownCalls.length).toBe(baselineMarkdown)

    // 2. Toggle discussionSideBySide preference -> openings layout attribute updates immediately.
    const openings = host.querySelector('.discussion-openings')
    expect(openings?.getAttribute('data-side-by-side')).toBeNull()
    act(() => { setPreference('discussionSideBySide', true) })
    expect(host.querySelector('.discussion-openings')?.getAttribute('data-side-by-side')).toBe('true')
    expect(domEnv.markdownCalls.length).toBe(baselineMarkdown)

    // 3. Switch Markdown theme -> ChatMarkdown re-renders with the new theme attribute.
    act(() => { setPreference('markdownTheme', 'neon') })
    expect(host.querySelector('.chat-markdown')?.getAttribute('data-md-theme')).toBe('neon')
    expect(domEnv.markdownCalls.length).toBeGreaterThan(baselineMarkdown)

    // 4. Switch locale -> memoized Post and ChatMarkdown re-render in English.
    const beforeLocale = domEnv.markdownCalls.length
    act(() => { setLocale('en') })
    expect(host.textContent).toContain(t('DiscussionView.independentAnswer'))
    expect(domEnv.markdownCalls.length).toBeGreaterThan(beforeLocale)
  })

  it('inserts @mention and focuses composer without re-rendering history when clicking a member @ button', () => {
    const posts = makeMultiRoundPosts(DISC_1, 3)
    useDiscussionPosts.setState({ [DISC_1]: posts }, true)
    const host = mount(createElement(DiscussionView, { id: DISC_1 }))

    const initialMarkdownCount = domEnv.markdownCalls.length
    const initialCopyCount = domEnv.copyButtonCalls.length
    const mentionBtn = host.querySelector('button[aria-label="@乙"]')
    const textarea = host.querySelector('textarea')
    if (!(mentionBtn instanceof domEnv.FakeElement) || !(textarea instanceof domEnv.FakeTextAreaElement)) {
      throw new Error('Expected mention button and composer textarea')
    }

    act(() => { mentionBtn.click() })
    expect(textarea.value).toBe('@乙 ')
    expect(textarea.focused).toBe(1)
    expect(domEnv.markdownCalls.length).toBe(initialMarkdownCount)
    expect(domEnv.copyButtonCalls.length).toBe(initialCopyCount)

    // Clicking the same member again does not duplicate the mention, and keeps focusing.
    act(() => { mentionBtn.click() })
    expect(textarea.value).toBe('@乙 ')
    expect(textarea.focused).toBe(2)
  })

  it('opens, filters, and picks from the @ mention menu without re-rendering post history', () => {
    const posts = makeMultiRoundPosts(DISC_1, 3)
    useDiscussionPosts.setState({ [DISC_1]: posts }, true)
    const host = mount(createElement(DiscussionView, { id: DISC_1 }))

    const initialMarkdownCount = domEnv.markdownCalls.length
    const initialCopyCount = domEnv.copyButtonCalls.length
    const textarea = host.querySelector('textarea')
    if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('Expected composer textarea')

    // Ordinary text and caret moves do not open the mention menu or re-render history.
    act(() => { setTextAreaValue(textarea, '先聊聊方案') })
    textarea.selectionStart = 2
    act(() => { textarea.dispatchEvent(new Event('select', { bubbles: true })) })
    expect(host.querySelector('.discussion-mention-menu')).toBeNull()

    // Typing @ opens the menu and narrows choices as a member name is typed.
    act(() => { setTextAreaValue(textarea, '先聊聊方案 @') })
    expect(host.querySelector('.discussion-mention-menu')).not.toBeNull()
    act(() => { setTextAreaValue(textarea, '先聊聊方案 @乙') })
    const options = host.querySelectorAll('.discussion-mention-option')
    expect(options).toHaveLength(1)
    const firstOption = options[0]
    if (!(firstOption instanceof HTMLElement)) throw new Error('Expected mention option')
    expect(firstOption.textContent).toContain('乙')

    act(() => { firstOption.click() })
    expect(textarea.value).toBe('先聊聊方案 @乙 ')
    expect(host.querySelector('.discussion-mention-menu')).toBeNull()
    expect(domEnv.markdownCalls.length).toBe(initialMarkdownCount)
    expect(domEnv.copyButtonCalls.length).toBe(initialCopyCount)
  })

  it('preserves separate drafts across discussions when switching views', () => {
    useDiscussionPosts.setState({ [DISC_1]: [], [DISC_2]: [] }, true)
    const host = mount(createElement(DiscussionView, { id: DISC_1 }))
    const firstInput = host.querySelector('textarea')
    if (!(firstInput instanceof HTMLTextAreaElement)) throw new Error('Expected textarea')

    act(() => { setTextAreaValue(firstInput, '群聊一的草稿') })
    expect(firstInput.value).toBe('群聊一的草稿')

    // Switch to discussion 2 and type another draft.
    act(() => { root?.render(createElement(DiscussionView, { id: DISC_2 })) })
    const secondInput = host.querySelector('textarea')
    if (!(secondInput instanceof HTMLTextAreaElement)) throw new Error('Expected textarea')
    expect(secondInput.value).toBe('')
    act(() => { setTextAreaValue(secondInput, '群聊二的草稿') })
    expect(secondInput.value).toBe('群聊二的草稿')

    // Switch back to discussion 1: original draft is restored intact.
    act(() => { root?.render(createElement(DiscussionView, { id: DISC_1 })) })
    const restoredInput = host.querySelector('textarea')
    if (!(restoredInput instanceof HTMLTextAreaElement)) throw new Error('Expected textarea')
    expect(restoredInput.value).toBe('群聊一的草稿')
  })

  it('disables send and header controls while sending, clears the draft, and pins the post list to the bottom on send', async () => {
    const posts = makeMultiRoundPosts(DISC_1, 2)
    useDiscussionPosts.setState({ [DISC_1]: posts }, true)
    const sent = Promise.withResolvers<DiscussionPost>()
    const calls: Array<{ method: string; params: unknown }> = []
    useCore.setState({
      rpc: makeConnection((method, params) => {
        calls.push({ method, params })
        if (method === 'discussions.post') return sent.promise
        return null
      })
    })

    const host = mount(createElement(DiscussionView, { id: DISC_1 }))
    const list = host.querySelector('.discussion-list')
    const textarea = host.querySelector('textarea')
    if (!(list instanceof domEnv.FakeElement) || !(textarea instanceof HTMLTextAreaElement)) {
      throw new Error('Expected list and textarea')
    }

    // Simulate scrolling up away from bottom so pinned becomes false.
    list.scrollHeight = 1200
    list.clientHeight = 400
    list.scrollTop = 100
    act(() => { list.dispatchEvent(new domEnv.FakeEvent('scroll', { bubbles: false })) })

    act(() => { setTextAreaValue(textarea, '请总结一下最终结论') })
    const sendBtn = host.querySelector('.chat-input-button')
    const actionBtn = host.querySelector('.toolbar .discussion-action')
    if (!(sendBtn instanceof domEnv.FakeElement) || !(actionBtn instanceof domEnv.FakeElement)) {
      throw new Error('Expected send button and header action button')
    }
    expect(sendBtn.disabled).toBe(false)
    expect(actionBtn.disabled).toBe(false)

    // Start sending: both send button and header action button become disabled while in flight.
    act(() => { sendBtn.click() })
    expect(calls).toContainEqual({
      method: 'discussions.post',
      params: { id: DISC_1, text: '请总结一下最终结论', mentions: [] }
    })
    expect(sendBtn.disabled).toBe(true)
    expect(actionBtn.disabled).toBe(true)

    const userPost = DiscussionPost.parse({
      id: uuid(4001),
      discussionId: DISC_1,
      sequence: 8,
      round: 2,
      memberId: null,
      kind: 'user',
      text: '请总结一下最终结论',
      mentions: [],
      state: 'done',
      error: null,
      createdAt: 30_000,
      updatedAt: 30_000
    })
    await act(async () => {
      sent.resolve(userPost)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    // Draft is cleared, controls re-enabled, and new post scrolls the list back to bottom.
    expect(textarea.value).toBe('')
    expect(actionBtn.disabled).toBe(false)
    list.scrollHeight = 1400
    act(() => { receiveDiscussionPosts(DISC_1, [userPost]) })
    expect(list.scrollTop).toBe(1400)
  })
})
