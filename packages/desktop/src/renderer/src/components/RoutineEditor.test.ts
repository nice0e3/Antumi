import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { AGENT_KINDS, agentDescriptor, createRpcClient, Routine, rpcSchemas, type ChatCatalog, type RpcConnection } from '@antumi/protocol'
import { routineCopySeed } from '../configuration-copy'
import { useCore } from '../core-store'
import { usePreferences } from '../preferences'
import { ROUTINE_TEMPLATES } from '../routine-templates'
import { RoutineEditor } from './RoutineEditor'

const captured = vi.hoisted(() => ({ nodes: [] as { type: unknown; props: Record<string, unknown> }[] }))
const catalogs = vi.hoisted(() => ({ value: undefined as ChatCatalog | null | undefined }))

// The editor asks the agent for its models; a test hands back the catalog it wants, or none yet.
vi.mock('../agent-models', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../agent-models')>()
  return { ...actual, useProviderCatalog: () => catalogs.value }
})

vi.mock('react/jsx-runtime', async (importOriginal) => {
  const runtime = await importOriginal<typeof import('react/jsx-runtime')>()
  const capture = (...args: Parameters<typeof runtime.jsx>) => {
    const [type, props] = args
    if (props && typeof props === 'object') captured.nodes.push({ type, props: Object.fromEntries(Object.entries(props)) })
    return runtime.jsx(...args)
  }
  return { ...runtime, jsx: capture, jsxs: capture }
})

vi.mock('react/jsx-dev-runtime', async (importOriginal) => {
  const runtime = await importOriginal<typeof import('react/jsx-dev-runtime')>()
  return { ...runtime, jsxDEV: (...args: Parameters<typeof runtime.jsxDEV>) => {
    const [type, props] = args
    if (props && typeof props === 'object') captured.nodes.push({ type, props: Object.fromEntries(Object.entries(props)) })
    return runtime.jsxDEV(...args)
  } }
})

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const now = new Date(2026, 10, 20, 12).getTime()

const cronRoutine = Routine.parse({
  id: id(1),
  title: '夜间巡检',
  enabled: false,
  schedule: { kind: 'cron', expression: '0 2 * * *' },
  target: { kind: 'new', agent: 'codex', projectPaths: ['/work/app'], text: '检查构建' },
  conversationMode: 'reuse',
  nextRunAt: null,
  lastFiredAt: null,
  unread: 0,
  lastRun: null,
  createdAt: 1,
  updatedAt: 2
})

let sent: Array<{ id: number; method: string; params: unknown }> = []

function connect() {
  sent = []
  const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
  const rpc: RpcConnection = { ...client, features: ['routines', 'routine-cron', 'routine-conversation-mode', 'provider-selection-v2', 'chat-options'], close: () => {}, closed: new Promise(() => {}) }
  useCore.setState({ rpc, connection: 'connected' })
}

function render(seed = routineCopySeed(cronRoutine, [cronRoutine])) {
  captured.nodes = []
  return renderToStaticMarkup(createElement(RoutineEditor, { routine: null, seed, onClose: vi.fn() }))
}

function node(predicate: (props: Record<string, unknown>) => boolean) {
  const found = captured.nodes.find((entry) => predicate(entry.props))
  if (!found) throw new Error('missing node')
  return found.props
}

const field = (label: string) => node((props) => props['aria-label'] === label)

function createdParams() {
  const button = node((props) => props.className === 'button primary modal-submit')
  if (typeof button.onClick !== 'function') throw new Error('create button has no click handler')
  button.onClick()
  const request = sent.find((entry) => entry.method === 'routines.create')
  if (!request) throw new Error('no create request')
  return rpcSchemas['routines.create'].params.parse(request.params)
}

const copyWith = (fields: Record<string, unknown>) => {
  const source = Routine.parse({ ...cronRoutine, schedule: { kind: 'daily', time: '08:30' }, target: { ...cronRoutine.target, ...fields } })
  return routineCopySeed(source, [source])
}
const catalogWith = (...models: { id: string; efforts: string[] }[]): ChatCatalog => ({
  models: models.map((model, index) => ({ ...model, label: model.id, description: null, isDefault: index === 0 }))
})
const firstInstalled = AGENT_KINDS.find((kind) => agentDescriptor(kind).capabilities.unattended) ?? 'claude'

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  usePreferences.setState({ defaultProviders: {} })
  catalogs.value = undefined
  captured.nodes = []
  vi.spyOn(Date, 'now').mockReturnValue(now)
  connect()
})

it('opens a copied Cron routine in the new-routine form with its source filled in', () => {
  const markup = render()
  expect(markup).toContain('新建定时')
  expect(markup).toContain('创建')
  expect(node((props) => props.className === 'input modal-input').value).toBe('夜间巡检（副本）')
  expect(node((props) => props.className === 'chat-input routine-editor-prompt').value).toBe('检查构建')
  expect(field('Cron 表达式').value).toBe('0 2 * * *')
  expect(markup).toContain('/work/app')
  expect(sent).toEqual([])
})

it('creates the edited copy instead of updating the routine it came from', () => {
  const seed = { ...routineCopySeed(cronRoutine, [cronRoutine]), title: '巡检修订', schedule: { kind: 'daily' as const, time: '08:30' } }
  render(seed)
  const submit = node((props) => props.className === 'button primary modal-submit')
  if (typeof submit.onClick !== 'function') throw new Error('create button has no click handler')
  submit.onClick()

  expect(sent).toHaveLength(1)
  expect(sent[0]).toEqual(expect.objectContaining({
    method: 'routines.create',
    params: expect.objectContaining({
      title: '巡检修订',
      schedule: { kind: 'daily', time: '08:30' },
      conversationMode: 'reuse',
      target: { kind: 'new', agent: 'codex', projectPaths: ['/work/app'], text: '检查构建' }
    })
  }))
  expect(sent.some((request) => request.method === 'routines.update')).toBe(false)
})

it('closes a copy without creating it', () => {
  const onClose = vi.fn()
  captured.nodes = []
  renderToStaticMarkup(createElement(RoutineEditor, { routine: null, seed: routineCopySeed(cronRoutine, [cronRoutine]), onClose }))
  const cancel = node((props) => props.className === 'button' && props.children === '取消')
  if (typeof cancel.onClick !== 'function') throw new Error('cancel button has no click handler')
  cancel.onClick()

  expect(onClose).toHaveBeenCalledOnce()
  expect(sent).toEqual([])
})

it('keeps a copied routine on the local provider when the device default changed', () => {
  usePreferences.setState({ defaultProviders: { codex: id(2) } })
  render(copyWith({}))
  expect(createdParams().target).not.toHaveProperty('modelProvider')
})

it('still starts a new routine from a template on the device default provider', () => {
  usePreferences.setState({ defaultProviders: { [firstInstalled]: id(2) } })
  captured.nodes = []
  renderToStaticMarkup(createElement(RoutineEditor, { routine: null, seed: null, template: ROUTINE_TEMPLATES[0], onClose: vi.fn() }))
  expect(createdParams().target).toMatchObject({ agent: firstInstalled, modelProvider: id(2) })
})

it('keeps the provider the copied rule was saved with', () => {
  usePreferences.setState({ defaultProviders: { codex: id(2) } })
  render(copyWith({ modelProvider: id(3) }))
  expect(createdParams().target).toMatchObject({ modelProvider: id(3) })
})

it('keeps a copied routine effort while the model catalog has yet to arrive', () => {
  render(copyWith({ model: 'gpt-5', effort: 'high' }))
  expect(createdParams().target).toMatchObject({ model: 'gpt-5', effort: 'high' })
})

it('keeps a copied routine effort when the model catalog could not be read', () => {
  catalogs.value = null
  render(copyWith({ model: 'gpt-5', effort: 'high' }))
  expect(createdParams().target).toMatchObject({ model: 'gpt-5', effort: 'high' })
})

it('keeps a copied routine effort the catalog lists for its model', () => {
  catalogs.value = catalogWith({ id: 'gpt-5', efforts: ['low', 'high'] })
  render(copyWith({ model: 'gpt-5', effort: 'high' }))
  expect(createdParams().target).toMatchObject({ model: 'gpt-5', effort: 'high' })
})

it('drops a copied routine effort its model no longer takes', () => {
  catalogs.value = catalogWith({ id: 'gpt-5', efforts: ['low'] })
  render(copyWith({ model: 'gpt-5', effort: 'high' }))
  expect(createdParams().target).not.toHaveProperty('effort')
})
