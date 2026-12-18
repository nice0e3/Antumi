import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRpcClient, type AccountCheckin, type AgentAccount, type RpcConnection } from '@antumi/protocol'

// Minimal DOM so React 19's real createRoot reconciler and effects run in Vitest's node runtime, with the text a row shows.
vi.hoisted(() => {
  class FakeNode {
    parentNode: FakeNode | null = null
    childNodes: FakeNode[] = []
    constructor(readonly nodeType: number, readonly nodeName: string, public ownerDocument: FakeDocument | null, public nodeValue: string | null = null) {}
    get firstChild(): FakeNode | null { return this.childNodes[0] ?? null }
    get lastChild(): FakeNode | null { return this.childNodes[this.childNodes.length - 1] ?? null }
    get nextSibling(): FakeNode | null {
      const siblings = this.parentNode?.childNodes ?? []
      return siblings[siblings.indexOf(this) + 1] ?? null
    }
    appendChild<T extends FakeNode>(child: T): T { return this.insertBefore(child, null) }
    insertBefore<T extends FakeNode>(child: T, before: FakeNode | null): T {
      child.parentNode?.removeChild(child)
      const index = before ? this.childNodes.indexOf(before) : -1
      if (index >= 0) this.childNodes.splice(index, 0, child)
      else this.childNodes.push(child)
      child.parentNode = this
      return child
    }
    removeChild<T extends FakeNode>(child: T): T {
      const index = this.childNodes.indexOf(child)
      if (index >= 0) this.childNodes.splice(index, 1)
      child.parentNode = null
      return child
    }
    remove() { this.parentNode?.removeChild(this) }
    addEventListener() {}
    removeEventListener() {}
    get textContent(): string { return this.nodeType === 3 ? this.nodeValue ?? '' : this.childNodes.map((child) => child.textContent).join('') }
    set textContent(value: string) {
      if (this.nodeType === 3) this.nodeValue = value
      else this.childNodes = value && this.ownerDocument ? [this.ownerDocument.createTextNode(value)] : []
    }
    get data(): string { return this.nodeValue ?? '' }
    set data(value: string) { this.nodeValue = value }
  }
  class FakeElement extends FakeNode {
    namespaceURI = 'http://www.w3.org/1999/xhtml'
    style: Record<string, string> = {}
    readonly attributes = new Map<string, string>()
    constructor(tag: string, doc: FakeDocument) { super(1, tag.toUpperCase(), doc) }
    get tagName(): string { return this.nodeName }
    setAttribute(name: string, value: string) { this.attributes.set(name, String(value)) }
    removeAttribute(name: string) { this.attributes.delete(name) }
  }
  class FakeDocument extends FakeNode {
    documentElement: FakeElement
    body: FakeElement
    defaultView: unknown
    constructor() {
      super(9, '#document', null)
      this.ownerDocument = this
      this.documentElement = new FakeElement('html', this)
      this.body = new FakeElement('body', this)
      this.appendChild(this.documentElement)
      this.documentElement.appendChild(this.body)
    }
    createElement(tag: string) { return new FakeElement(tag, this) }
    createTextNode(text: string) { return new FakeNode(3, '#text', this, text) }
    createComment(text: string) { return new FakeNode(8, '#comment', this, text) }
  }
  class FakeIFrameElement extends FakeElement {
    constructor(doc: FakeDocument) { super('iframe', doc) }
  }
  const doc = new FakeDocument()
  const win = { document: doc, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {}, HTMLElement: FakeElement, HTMLIFrameElement: FakeIFrameElement, Element: FakeElement, Node: FakeNode }
  doc.defaultView = win
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', doc)
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
  vi.stubGlobal('HTMLElement', FakeElement)
  vi.stubGlobal('HTMLIFrameElement', FakeIFrameElement)
  vi.stubGlobal('Element', FakeElement)
  vi.stubGlobal('Node', FakeNode)
})

import { useCore } from '../core-store'
import { AccountCheckinRow } from './AccountCheckin'

// A core that answers the page's reading of today's check-in, and can push what it read or claimed meanwhile.
function connect(today: AccountCheckin, deferred = false) {
  const asked: string[] = []
  let reply: (() => void) | undefined
  const client = createRpcClient((frame) => {
    const request: unknown = JSON.parse(frame)
    if (!request || typeof request !== 'object' || !('id' in request) || !('method' in request)) return
    asked.push(String(request.method))
    const answer = () => client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: today }))
    if (deferred) reply = answer
    else queueMicrotask(answer)
  })
  const rpc: RpcConnection = { ...client, features: ['account-checkin-status', 'account-own-checkin'], close() {}, closed: new Promise(() => {}) }
  const push = (params: { agent: string; id: string; status: AccountCheckin }) => client.receive(JSON.stringify({ jsonrpc: '2.0', method: 'accounts.checkinChanged', params }))
  return { rpc, asked, push, reply: () => reply?.() }
}

const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(Date.now())
const read = (state: AccountCheckin['state']): AccountCheckin => ({ state, day, timezone: 'Asia/Shanghai', streakDays: null, error: null, checkedAt: Date.now() })
const account: AgentAccount = { id: 'default', agent: 'trae', label: null, email: null, plan: null, signedIn: true, createdAt: 0, site: 'cn', checkin: true }

let root: Root | null = null
let container: HTMLElement | null = null
async function mount(): Promise<HTMLElement> {
  container = document.createElement('div')
  root = createRoot(container)
  await act(async () => { root?.render(createElement(AccountCheckinRow, { account })) })
  return container
}
const button = (node: { nodeName: string; textContent: string; childNodes: ArrayLike<unknown> }): boolean =>
  node.nodeName === 'BUTTON' || Array.from(node.childNodes as ArrayLike<typeof node>).some(button)

afterEach(() => {
  act(() => { root?.unmount() })
  root = null
  container = null
  useCore.setState(useCore.getInitialState(), true)
})

describe('today’s check-in row on an open account page', () => {
  it('keeps the notification when an earlier status lookup answers later', async () => {
    const core = connect(read('available'), true)
    useCore.setState({ rpc: core.rpc, connection: 'connected' })
    const row = await mount()
    expect(core.asked).toEqual(['accounts.checkinStatus'])
    await act(async () => { core.push({ agent: 'trae', id: 'default', status: read('checked-in') }) })
    await act(async () => { core.reply() })
    expect(row.textContent).toContain('今日已签到')
    expect(button(row)).toBe(false)
  })

  it('drops its button once the daily claim checks the account in, without the page asking again', async () => {
    const core = connect(read('available'))
    useCore.setState({ rpc: core.rpc, connection: 'connected' })
    const row = await mount()
    expect(row.textContent).toContain('今日未签到')
    expect(button(row)).toBe(true)
    expect(core.asked).toEqual(['accounts.checkinStatus'])

    // Another account's claim says nothing of this one.
    await act(async () => { core.push({ agent: 'trae', id: 'work', status: read('checked-in') }) })
    expect(button(row)).toBe(true)

    // The daily claim, in core, checks this account in while the page stays open.
    await act(async () => { core.push({ agent: 'trae', id: 'default', status: read('checked-in') }) })
    expect(row.textContent).toContain('今日已签到')
    expect(button(row)).toBe(false)
    expect(core.asked).toEqual(['accounts.checkinStatus'])
  })
})
