import { describe, expect, it } from 'vitest'
import type { PluginViewShown } from '@antumi/protocol'
import { initialViewFetch, reduceViewFetch, type ViewFetch, type ViewFetchEvent } from './plugin-view-state'

const tree = (title: string): PluginViewShown => ({ title, children: [] })
const run = (events: ViewFetchEvent[], from: ViewFetch = initialViewFetch) => events.reduce(reduceViewFetch, from)

describe('a view fetched as its surface comes and goes', () => {
  it('fetches when shown, and keeps the answer', () => {
    const shown = run([{ type: 'surface', key: 'a', visible: true }])
    expect(shown).toMatchObject({ loading: true, seq: 1, view: null })
    expect(run([{ type: 'loaded', seq: 1, view: tree('A') }], shown)).toMatchObject({ loading: false, view: tree('A'), error: null })
  })

  it('does not fetch while hidden, nor for a surface with no target yet', () => {
    expect(run([{ type: 'surface', key: 'a', visible: false }]).seq).toBe(0)
    expect(run([{ type: 'surface', key: null, visible: true }]).seq).toBe(0)
  })

  it('fetches again for another target, dropping what the last one drew', () => {
    const first = run([{ type: 'surface', key: 'a', visible: true }, { type: 'loaded', seq: 1, view: tree('A') }])
    const second = reduceViewFetch(first, { type: 'surface', key: 'b', visible: true })
    expect(second).toMatchObject({ key: 'b', view: null, loading: true, seq: 2 })
  })

  it('keeps what is drawn while a change is fetched, and ignores an answer to an earlier fetch', () => {
    const drawn = run([{ type: 'surface', key: 'a', visible: true }, { type: 'loaded', seq: 1, view: tree('A') }])
    const changed = reduceViewFetch(drawn, { type: 'changed' })
    expect(changed).toMatchObject({ loading: true, seq: 2, view: tree('A') })
    expect(reduceViewFetch(changed, { type: 'loaded', seq: 1, view: tree('late') }).view).toEqual(tree('A'))
    expect(reduceViewFetch(changed, { type: 'loaded', seq: 2, view: tree('B') })).toMatchObject({ view: tree('B'), loading: false })
  })

  it('remembers a change that came while hidden and fetches once shown, not before', () => {
    const drawn = run([{ type: 'surface', key: 'a', visible: true }, { type: 'loaded', seq: 1, view: tree('A') }, { type: 'surface', key: 'a', visible: false }])
    const changed = reduceViewFetch(drawn, { type: 'changed' })
    expect(changed).toMatchObject({ stale: true, loading: false, seq: 1 })
    expect(reduceViewFetch(changed, { type: 'surface', key: 'a', visible: true })).toMatchObject({ stale: false, loading: true, seq: 2, view: tree('A') })
  })

  it('shows what it has, unchanged, when brought back with nothing changed', () => {
    const hidden = run([{ type: 'surface', key: 'a', visible: true }, { type: 'loaded', seq: 1, view: tree('A') }, { type: 'surface', key: 'a', visible: false }])
    expect(reduceViewFetch(hidden, { type: 'surface', key: 'a', visible: true })).toMatchObject({ loading: false, seq: 1, view: tree('A') })
  })

  it('says why a fetch failed, keeps the old tree, and fetches again when shown after a failure', () => {
    const drawn = run([{ type: 'surface', key: 'a', visible: true }, { type: 'loaded', seq: 1, view: tree('A') }, { type: 'changed' }])
    const failed = reduceViewFetch(drawn, { type: 'failed', seq: 2, message: 'boom' })
    expect(failed).toMatchObject({ error: 'boom', loading: false, view: tree('A') })
    const hidden = reduceViewFetch(failed, { type: 'surface', key: 'a', visible: false })
    expect(reduceViewFetch(hidden, { type: 'surface', key: 'a', visible: true })).toMatchObject({ loading: true, seq: 3 })
  })

  it('ignores a change with nothing to follow', () => {
    expect(reduceViewFetch(initialViewFetch, { type: 'changed' })).toBe(initialViewFetch)
  })
})
