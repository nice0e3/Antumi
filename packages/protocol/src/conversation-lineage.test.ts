import { describe, expect, it } from 'vitest'
import { childrenShownWhenFolded, conversationOrigin, nestByOrigin, originCounts, taskOrigin, type ItemOrigin, type LineageNode } from './conversation-lineage'

type Row = { id: string; conversationId: string | null; origin: ItemOrigin | null; waiting?: boolean }

const keys = { conversationId: (row: Row) => row.conversationId, origin: (row: Row) => row.origin }
const row = (id: string, origin: ItemOrigin | null = null, conversationId: string | null = id): Row => ({ id, conversationId, origin })
const delegated = (sourceId: string): ItemOrigin => ({ kind: 'delegated', sourceId })
const forked = (sourceId: string): ItemOrigin => ({ kind: 'forked', sourceId })
const investigated = (sourceId: string): ItemOrigin => ({ kind: 'investigated', sourceId })

// Flattened shape: root id followed by its children's ids.
function shape(nodes: LineageNode<Row>[]): string[][] {
  return nodes.map((node) => [node.item.id, ...node.children.map((child) => child.item.id)])
}

function nodeAt(nodes: LineageNode<Row>[], index: number): LineageNode<Row> {
  const node = nodes[index]
  if (!node) throw new Error(`no node at ${index}`)
  return node
}

function allIds(nodes: LineageNode<Row>[]): string[] {
  return nodes.flatMap((node) => [node.item.id, ...node.children.map((child) => child.item.id)])
}

describe('conversation origins', () => {
  it('prefers delegation over a fork and reads a task investigation', () => {
    expect(conversationOrigin({ parentConversationId: 'p', forkedFromId: 'f' })).toEqual(delegated('p'))
    expect(conversationOrigin({ parentConversationId: null, forkedFromId: 'f' })).toEqual(forked('f'))
    expect(conversationOrigin({})).toBeNull()
    expect(taskOrigin({ sourceInvestigationConversationId: 'i' })).toEqual(investigated('i'))
    expect(taskOrigin({ sourceInvestigationConversationId: null })).toBeNull()
  })
})

describe('nestByOrigin', () => {
  it('keeps a list without origins as it is', () => {
    const rows = [row('a'), row('b'), row('c')]
    const nodes = nestByOrigin(rows, keys)
    expect(shape(nodes)).toEqual([['a'], ['b'], ['c']])
    expect(nodes.every((node) => node.origin === null && node.children.length === 0)).toBe(true)
  })

  it('nests delegated, forked and investigated items under one root, counted by kind', () => {
    const rows = [row('root'), row('member', delegated('root')), row('fork', forked('root')), row('task', investigated('root'), 'task-chat'), row('other')]
    const nodes = nestByOrigin(rows, keys)
    expect(shape(nodes)).toEqual([['root', 'member', 'fork', 'task'], ['other']])
    expect(originCounts(nodeAt(nodes, 0))).toEqual({ delegated: 1, forked: 1, investigated: 1 })
    expect(originCounts(nodeAt(nodes, 1))).toEqual({ delegated: 0, forked: 0, investigated: 0 })
    expect(nodeAt(nodes, 0).children.every((child) => child.children.length === 0)).toBe(true)
  })

  it('matches a task row by its chat, both as delegation caller and as investigated task', () => {
    const rows = [row('investigation'), row('task', investigated('investigation'), 'task-chat'), row('member', delegated('task-chat'))]
    // The member's caller is itself nested, so the member joins the top root.
    expect(shape(nestByOrigin(rows, keys))).toEqual([['investigation', 'task', 'member']])
    expect(shape(nestByOrigin([row('task', null, 'task-chat'), row('member', delegated('task-chat'))], keys))).toEqual([['task', 'member']])
    // A task without a chat yet can be nested but can never be a source.
    expect(shape(nestByOrigin([row('investigation'), row('draft', investigated('investigation'), null)], keys))).toEqual([['investigation', 'draft']])
  })

  it('leaves an item whose source is missing as a root that keeps its origin', () => {
    const nodes = nestByOrigin([row('a'), row('fork', forked('deleted'))], keys)
    expect(shape(nodes)).toEqual([['a'], ['fork']])
    expect(nodeAt(nodes, 1).origin).toEqual(forked('deleted'))
  })

  it('puts a fork of a fork under the top root while its origin names its direct source', () => {
    const rows = [row('second', forked('first')), row('top'), row('first', forked('top')), row('nested', delegated('member')), row('member', delegated('top'))]
    const nodes = nestByOrigin(rows, keys)
    expect(shape(nodes)).toEqual([['top', 'second', 'first', 'nested', 'member']])
    expect(nodeAt(nodes, 0).children.map((child) => child.origin)).toEqual([forked('first'), forked('top'), delegated('member'), delegated('top')])
  })

  it('turns cycles and self-references into roots without looping', () => {
    const rows = [row('self', forked('self')), row('a', forked('b')), row('b', forked('a')), row('c', delegated('a'))]
    const nodes = nestByOrigin(rows, keys)
    expect(shape(nodes)).toEqual([['self'], ['a', 'c'], ['b']])
    expect(nodeAt(nodes, 0).origin).toEqual(forked('self'))
    const ring = nestByOrigin([row('x', forked('z')), row('y', forked('x')), row('z', forked('y')), row('w', forked('y'))], keys)
    expect(allIds(ring).sort()).toEqual(['w', 'x', 'y', 'z'])
    expect(shape(ring)).toEqual([['x'], ['y', 'w'], ['z']])
  })

  it('lets the first item standing for a conversation id be the target', () => {
    const rows = [row('first', null, 'dup'), row('second', null, 'dup'), row('child', forked('dup')), row('echo', forked('dup'), 'dup')]
    const nodes = nestByOrigin(rows, keys)
    expect(shape(nodes)).toEqual([['first', 'child', 'echo'], ['second']])
  })

  it('places a family at its first member by default, or at its root', () => {
    // Newest first: an active child lifts its family above 'b'.
    const rows = [row('child', delegated('root')), row('b'), row('root'), row('c')]
    expect(shape(nestByOrigin(rows, keys))).toEqual([['root', 'child'], ['b'], ['c']])
    expect(shape(nestByOrigin(rows, keys, { familyAt: 'first' }))).toEqual([['root', 'child'], ['b'], ['c']])
    expect(shape(nestByOrigin(rows, keys, { familyAt: 'root' }))).toEqual([['b'], ['root', 'child'], ['c']])
  })

  it('outputs every input item exactly once', () => {
    const rows = [
      row('a'), row('b', forked('a')), row('c', delegated('b')), row('d', forked('gone')), row('e', forked('e')),
      row('f', forked('g')), row('g', forked('f')), row('h', investigated('c'), null), row('i', null, 'a'), row('j', forked('i'))
    ]
    for (const familyAt of ['first', 'root'] as const) {
      const nodes = nestByOrigin(rows, keys, { familyAt })
      const ids = allIds(nodes)
      expect(ids).toHaveLength(rows.length)
      expect(new Set(ids)).toEqual(new Set(rows.map((r) => r.id)))
      expect(nodes.every((node) => node.children.every((child) => child.children.length === 0))).toBe(true)
    }
  })

  it('handles a long chain without recursion limits', () => {
    const rows = [row('n0'), ...Array.from({ length: 20000 }, (_, k) => row(`n${k + 1}`, forked(`n${k}`)))]
    const nodes = nestByOrigin(rows, keys)
    expect(nodes).toHaveLength(1)
    expect(nodeAt(nodes, 0).children).toHaveLength(20000)
  })
})

describe('childrenShownWhenFolded', () => {
  it('keeps the children waiting on the user, in order', () => {
    const rows: Row[] = [row('root'), { ...row('a', delegated('root')), waiting: true }, row('b', forked('root')), { ...row('c', delegated('root')), waiting: true }]
    const root = nodeAt(nestByOrigin(rows, keys), 0)
    expect(childrenShownWhenFolded(root, (item) => item.waiting === true).map((child) => child.item.id)).toEqual(['a', 'c'])
    expect(childrenShownWhenFolded(root, () => false)).toEqual([])
  })
})
