import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRpcClient, ModelProvider, type AgentKind, type ChatCatalog, type ChatItem, type Conversation, type RpcConnection } from '@antumi/protocol'

// Minimal DOM stub so React 19's real createRoot reconciler and effects run in Vitest's node runtime.
vi.hoisted(() => {
  class FakeNode {
    nodeType: number
    nodeName: string
    parentNode: FakeNode | null = null
    childNodes: FakeNode[] = []
    ownerDocument: FakeDocument | null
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
    appendChild<T extends FakeNode>(child: T): T { return this.insertBefore(child, null) }
    insertBefore<T extends FakeNode>(child: T, before: FakeNode | null): T {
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
    remove() { this.parentNode?.removeChild(this) }
    addEventListener() {}
    removeEventListener() {}
    set textContent(_value: string) { this.childNodes = [] }
    get textContent(): string { return '' }
  }

  class FakeElement extends FakeNode {
    tagName: string
    namespaceURI = 'http://www.w3.org/1999/xhtml'
    style: Record<string, string> = {}
    constructor(tag: string, doc: FakeDocument) {
      super(1, tag.toUpperCase(), doc)
      this.tagName = tag.toUpperCase()
    }
    setAttribute() {}
    removeAttribute() {}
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
    createTextNode(text: string) { return new FakeNode(3, text, this) }
    createComment(text: string) { return new FakeNode(8, text, this) }
  }

  class FakeIFrameElement extends FakeElement {
    constructor(doc: FakeDocument) { super('iframe', doc) }
  }

  const doc = new FakeDocument()
  const win = {
    document: doc,
    antumi: undefined,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    HTMLElement: FakeElement,
    HTMLIFrameElement: FakeIFrameElement,
    Element: FakeElement,
    Node: FakeNode
  }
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

// The composer's pickers as props only: what a mounted ChatOptionsBar offers is what it hands them.
vi.mock('./components/ChatPicker', async (importOriginal) => ({
  ...await importOriginal<typeof import('./components/ChatPicker')>(),
  ChatModelPicker: vi.fn(() => null),
  ChatPicker: () => null
}))
vi.mock('./components/ProviderPicker', () => ({ ProviderPicker: () => null }))
vi.mock('./components/AccountPicker', () => ({ AccountPicker: () => null }))

import { useCore } from './core-store'
import { useProviderCatalogState, type AgentCatalogState } from './agent-models'
import { ChatModelPicker } from './components/ChatPicker'
import { ChatOptionsBar } from './components/ChatOptionsBar'

type PendingRequest = {
  id: number
  params: unknown
  resolve: (result: ChatCatalog | null) => void
  reject: (message?: string) => void
}

function makeRpc(features: readonly string[] = ['chat-catalog-refresh']) {
  const requests: PendingRequest[] = []
  const client = createRpcClient((frame) => {
    const parsed: unknown = JSON.parse(frame)
    if (!parsed || typeof parsed !== 'object' || !('id' in parsed) || !('method' in parsed)) return
    const id = typeof parsed.id === 'number' ? parsed.id : -1
    const params = 'params' in parsed ? parsed.params : undefined
    requests.push({
      id,
      params,
      resolve: (result) => client.receive(JSON.stringify({ jsonrpc: '2.0', id, result })),
      reject: (message = 'failed') => client.receive(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message } }))
    })
  })
  const rpc: RpcConnection = { ...client, features, close() {}, closed: Promise.resolve() }
  return { rpc, requests }
}

const catalogOf = (...ids: string[]): ChatCatalog => ({
  models: ids.map((id, index) => ({ id, label: id, description: null, efforts: [], isDefault: index === 0 }))
})

const makeProvider = (revision = 1): ModelProvider => ModelProvider.parse({
  id: 'gw',
  name: 'Gateway',
  preset: 'custom',
  anthropic: null,
  openai: { responsesUrl: null, chatUrl: 'https://gw.example/v1/chat/completions' },
  models: [{ id: 'gw-model', label: 'GW', contextWindow: null, maxOutput: null, efforts: [] }],
  defaultModel: 'gw-model',
  smallModel: 'gw-model',
  agents: ['opencode'],
  hasKey: true,
  revision,
  createdAt: 0,
  updatedAt: 0
})

let container: HTMLElement | null = null
let root: Root | null = null
let latest: AgentCatalogState | null = null

function Harness({ agent, selected, enabled }: { agent: AgentKind | null; selected: string | null; enabled: boolean }) {
  latest = useProviderCatalogState(agent, selected, enabled)
  return createElement('div')
}

function renderHarness(props: { agent: AgentKind | null; selected: string | null; enabled: boolean }) {
  if (!root) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  }
  act(() => {
    root?.render(createElement(Harness, props))
  })
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  latest = null
  useCore.setState({ ...useCore.getInitialState(), modelProviders: [makeProvider(1)] }, true)
})

afterEach(() => {
  if (root) {
    act(() => { root?.unmount() })
    root = null
  }
  container?.remove()
  container = null
})

describe('useProviderCatalogState', () => {
  it('re-fetches when a member editor re-opens or rpc reconnects without clearing the known list', async () => {
    const { rpc, requests } = makeRpc()
    useCore.setState({ rpc })

    renderHarness({ agent: 'opencode', selected: null, enabled: true })
    expect(latest?.catalog).toBeUndefined()
    expect(requests.map((each) => each.params)).toEqual([{ agent: 'opencode' }])

    requests[0]!.resolve(catalogOf('local/v1'))
    await flush()
    expect(latest?.catalog?.models.map((each) => each.id)).toEqual(['local/v1'])

    // Collapse then re-open the member row: keeps old list visible while fetching the updated catalog.
    renderHarness({ agent: 'opencode', selected: null, enabled: false })
    renderHarness({ agent: 'opencode', selected: null, enabled: true })
    expect(latest?.catalog?.models.map((each) => each.id)).toEqual(['local/v1'])
    expect(requests).toHaveLength(2)
    requests[1]!.resolve(catalogOf('local/v1', 'local/v2'))
    await flush()
    expect(latest?.catalog?.models.map((each) => each.id)).toEqual(['local/v1', 'local/v2'])

    // Reconnecting rpc keeps the previous list visible (never flashes undefined) while fetching freshly.
    const reconnected = makeRpc(['chat-catalog-refresh'])
    act(() => { useCore.setState({ rpc: reconnected.rpc }) })
    expect(latest?.catalog?.models.map((each) => each.id)).toEqual(['local/v1', 'local/v2'])
    expect(reconnected.requests.map((each) => each.params)).toEqual([{ agent: 'opencode' }])
    reconnected.requests[0]!.resolve(catalogOf('local/v1', 'local/v2', 'local/v3'))
    await flush()
    expect(latest?.catalog?.models.map((each) => each.id)).toEqual(['local/v1', 'local/v2', 'local/v3'])
  })

  it('triggers refresh: true for native agents, degrades on old cores and omits refresh for providers', async () => {
    const { rpc, requests } = makeRpc(['chat-catalog-refresh'])
    useCore.setState({ rpc })

    renderHarness({ agent: 'opencode', selected: null, enabled: true })
    requests[0]!.resolve(catalogOf('local/v1'))
    await flush()
    expect(latest?.refresh).toBeTypeOf('function')

    act(() => { latest?.refresh?.() })
    expect(latest?.refreshing).toBe(true)
    expect(requests[1]!.params).toEqual({ agent: 'opencode', refresh: true })
    // Repeated clicks while a manual refresh is in flight do not launch duplicate probes.
    act(() => { latest?.refresh?.() })
    expect(requests).toHaveLength(2)

    requests[1]!.resolve(catalogOf('local/v1', 'local/fresh'))
    await flush()
    expect(latest?.refreshing).toBe(false)
    expect(latest?.catalog?.models.map((each) => each.id)).toEqual(['local/v1', 'local/fresh'])

    // Selecting a model provider omits manual refresh; shallow provider updates with unchanged revision do not refetch.
    renderHarness({ agent: 'opencode', selected: 'gw', enabled: true })
    expect(latest?.refresh).toBeUndefined()
    expect(requests[2]!.params).toEqual({ agent: 'opencode', modelProvider: 'gw' })
    requests[2]!.resolve(catalogOf('antumi-gw/gw-model'))
    await flush()
    act(() => { useCore.setState({ modelProviders: [makeProvider(1)] }) })
    expect(requests).toHaveLength(3)

    // Missing provider id also keeps manual refresh hidden.
    renderHarness({ agent: 'opencode', selected: 'deleted-provider', enabled: true })
    expect(latest?.refresh).toBeUndefined()

    // Old core without chat-catalog-refresh hides manual refresh while keeping the last loaded list visible during reconnect.
    renderHarness({ agent: 'opencode', selected: null, enabled: true })
    const oldCore = makeRpc([])
    act(() => { useCore.setState({ rpc: oldCore.rpc }) })
    expect(latest?.refresh).toBeUndefined()
    expect(latest?.catalog?.models.map((each) => each.id)).toEqual(['local/v1', 'local/fresh'])
    expect(oldCore.requests.map((each) => each.params)).toEqual([{ agent: 'opencode' }])

    // A failed manual refresh settles back to refreshing: false and keeps the list it had.
    const failing = makeRpc(['chat-catalog-refresh'])
    act(() => { useCore.setState({ rpc: failing.rpc }) })
    failing.requests[0]!.resolve(catalogOf('local/v1'))
    await flush()
    act(() => { latest?.refresh?.() })
    expect(latest?.refreshing).toBe(true)
    failing.requests[1]!.reject('probe failed')
    await flush()
    expect(latest?.refreshing).toBe(false)
    expect(latest?.refreshFailed).toBe(true)
    expect(latest?.catalog?.models.map((each) => each.id)).toEqual(['local/v1'])
  })

  it('keeps a native list when its CLI answers nothing, and clears the failure on the next answer', async () => {
    const { rpc, requests } = makeRpc(['chat-catalog-refresh'])
    useCore.setState({ rpc })

    // Nothing known yet: null is the answer, shown as the agent's default.
    renderHarness({ agent: 'opencode', selected: null, enabled: true })
    requests[0]!.resolve(null)
    await flush()
    expect(latest?.catalog).toBeNull()
    expect(latest?.refreshFailed).toBe(false)

    act(() => { latest?.refresh?.() })
    requests[1]!.resolve(catalogOf('local/v1'))
    await flush()
    expect(latest?.catalog?.models.map((each) => each.id)).toEqual(['local/v1'])

    act(() => { latest?.refresh?.() })
    requests[2]!.resolve(null)
    await flush()
    expect(latest?.refreshFailed).toBe(true)
    expect(latest?.catalog?.models.map((each) => each.id)).toEqual(['local/v1'])

    // A re-opened editor whose probe fails (say, a config edit broke it) keeps the list too.
    renderHarness({ agent: 'opencode', selected: null, enabled: false })
    renderHarness({ agent: 'opencode', selected: null, enabled: true })
    expect(latest?.refreshFailed).toBe(false)
    requests[3]!.resolve(null)
    await flush()
    expect(latest?.catalog?.models.map((each) => each.id)).toEqual(['local/v1'])

    act(() => { latest?.refresh?.() })
    requests[4]!.resolve(catalogOf('local/v1', 'local/v2'))
    await flush()
    expect(latest?.refreshFailed).toBe(false)
    expect(latest?.catalog?.models.map((each) => each.id)).toEqual(['local/v1', 'local/v2'])

    // A provider that answers null no longer serves the agent: that empties its list.
    renderHarness({ agent: 'opencode', selected: 'gw', enabled: true })
    requests[5]!.resolve(catalogOf('antumi-gw/gw-model'))
    await flush()
    renderHarness({ agent: 'opencode', selected: 'gw', enabled: false })
    renderHarness({ agent: 'opencode', selected: 'gw', enabled: true })
    requests[6]!.resolve(null)
    await flush()
    expect(latest?.catalog).toBeNull()
  })

  it('silently discards stale responses when switching agents, switching providers, or unmounting mid-flight', async () => {
    const { rpc, requests } = makeRpc(['chat-catalog-refresh'])
    useCore.setState({ rpc })

    renderHarness({ agent: 'opencode', selected: null, enabled: true })
    requests[0]!.resolve(catalogOf('local/v1'))
    await flush()

    // Start manual refresh for opencode, then switch agent to claude before it resolves.
    act(() => { latest?.refresh?.() })
    expect(latest?.refreshing).toBe(true)
    const opencodeRefresh = requests[1]!
    renderHarness({ agent: 'claude', selected: null, enabled: true })
    expect(latest?.refreshing).toBe(false)
    const claudeLoad = requests[2]!
    claudeLoad.resolve(catalogOf('claude-sonnet'))
    await flush()
    expect(latest?.catalog?.models.map((each) => each.id)).toEqual(['claude-sonnet'])

    // Late arrival of the stale opencode refresh must not touch claude's catalog or refreshing flag.
    opencodeRefresh.resolve(catalogOf('local/stale'))
    await flush()
    expect(latest?.catalog?.models.map((each) => each.id)).toEqual(['claude-sonnet'])
    expect(latest?.refreshing).toBe(false)

    // Switching back to opencode must not see the discarded stale result; it fetches freshly.
    renderHarness({ agent: 'opencode', selected: null, enabled: true })
    expect(latest?.catalog?.models.map((each) => each.id)).toEqual(['local/v1'])
    const opencodeAfterBack = requests[3]!

    // Unmounting mid-flight discards the pending response cleanly.
    act(() => { root?.unmount(); root = null })
    opencodeAfterBack.resolve(catalogOf('local/after-unmount'))
    await flush()
  })
})

describe('a conversation left open on a model provider (#544)', () => {
  const provider = (revision: number, ...ids: string[]) => ModelProvider.parse({
    ...makeProvider(revision), agents: ['codex'], openai: { responsesUrl: 'https://gw.example/v1/responses', chatUrl: null },
    models: ids.map((id) => ({ id, label: null, contextWindow: null, maxOutput: null, efforts: [] }))
  })
  const conversation: Conversation = {
    id: 'open', title: 'Open chat', titleLocked: false, agent: 'codex', workspacePath: '/repo', projectPaths: [], managedWorkspace: false,
    sessionId: 'running', createdAt: 0, updatedAt: 0, modelProvider: 'gw', chat: { turn: 'idle' },
    chatOptions: { permissionMode: null, model: null, effort: null, account: null }
  }
  // What the stage listed as it started, before the provider was edited.
  const state: Extract<ChatItem, { kind: 'state' }> = {
    id: 'state', stageId: 'stage', at: 0, revision: 1, kind: 'state', permissionMode: null, permissionModes: [], model: 'gw-model',
    models: [{ id: 'gw-model', label: 'gw-model', description: null, efforts: [], isDefault: true }, { id: 'gw-old', label: 'gw-old', description: null, efforts: [], isDefault: false }],
    effort: null, context: null, todos: [], activity: null, turnUsage: null, queued: null, queue: [], steerable: false, commands: []
  }
  const offered = () => vi.mocked(ChatModelPicker).mock.lastCall?.[0].models.map((each) => each.value)
  const catalogAsks = (requests: PendingRequest[]) => requests.filter((each) => JSON.stringify(each.params) === JSON.stringify({ agent: 'codex', modelProvider: 'gw' }))

  function mount(sessionId: string | null = 'running') {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => { root?.render(createElement(ChatOptionsBar, { conversation: { ...conversation, sessionId }, state })) })
  }

  it.each(['running', null])('offers the models saved in settings since, without reopening the chat (session %s)', async (sessionId) => {
    vi.mocked(ChatModelPicker).mockClear()
    const { rpc, requests } = makeRpc(['provider-models-current'])
    useCore.setState({ rpc, modelProviders: [provider(1, 'gw-model', 'gw-old')] })
    mount(sessionId)
    catalogAsks(requests)[0]!.resolve(catalogOf('gw-model', 'gw-old'))
    await flush()
    expect(offered()).toEqual(['gw-model', 'gw-old'])

    // Saved in settings: one added, one removed; modelProviders.changed brings the new revision.
    act(() => { useCore.setState({ modelProviders: [provider(2, 'gw-model', 'gw-new')] }) })
    expect(catalogAsks(requests)).toHaveLength(2)
    catalogAsks(requests)[1]!.resolve(catalogOf('gw-model', 'gw-new'))
    await flush()
    expect(offered()).toEqual(['gw-model', 'gw-new'])
  })

  it('keeps to the stage\'s list on an older core, whose next start would not take the new ones', async () => {
    vi.mocked(ChatModelPicker).mockClear()
    const { rpc, requests } = makeRpc([])
    useCore.setState({ rpc, modelProviders: [provider(2, 'gw-model', 'gw-new')] })
    mount()
    await flush()
    expect(catalogAsks(requests)).toHaveLength(0)
    expect(offered()).toEqual(['gw-model', 'gw-old'])
  })
})
