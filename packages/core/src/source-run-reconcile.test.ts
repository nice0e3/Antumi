import { describe, expect, it } from 'vitest'
import { SourceRunStop, type SourceTransitions } from '@antumi/protocol'
import { RECONCILE_INTERVAL_MS, SourceRunChecks, assigneeNames, reconcile, runFacts, sendSourceRunMessage, sourceRunSent, type SourceRunFacts } from './source-run-reconcile'
import { Rejection } from './rejection'

const me = { id: 'me', name: 'Me' }
const qa = { id: 'qa', name: 'QA Lead' }
const dev = { id: 'dev', name: '' }
const facts = (statusCategory: SourceTransitions['statusCategory'], assignees?: SourceTransitions['assignees'], viewer: SourceTransitions['viewer'] = me): SourceTransitions =>
  ({ status: statusCategory, statusCategory, options: [], viewer, assignees })
const start = (statusCategory: SourceTransitions['statusCategory'], assignees?: SourceTransitions['assignees']): SourceRunFacts =>
  runFacts(facts(statusCategory, assignees), 1)

describe('reconcile', () => {
  it.each<[string, SourceRunFacts, SourceTransitions | null, ReturnType<typeof reconcile>]>([
    ['goes on while nothing changed', start('doing', [me]), facts('doing', [me]), { stop: false }],
    ['stops once the issue is done', start('doing', [me]), facts('done', [me]), { stop: true, cause: 'done', message: '事项已被完成或关闭' }],
    ['stops once an unassigned issue is closed', start('todo', []), facts('done', []), { stop: true, cause: 'done', message: '事项已被完成或关闭' }],
    ['does not stop again for an issue already done', start('done', [me]), facts('done', [me]), { stop: false }],
    ['stops once the user\'s issue is reassigned', start('doing', [me]), facts('doing', [qa]), { stop: true, cause: 'reassigned', assignee: 'QA Lead', message: '事项已改派给 QA Lead' }],
    ['stops once a shared issue leaves the user', start('doing', [me, qa]), facts('doing', [qa, dev]), { stop: true, cause: 'reassigned', assignee: 'QA Lead、dev', message: '事项已改派给 QA Lead、dev' }],
    ['goes on when the user is still among them', start('doing', [me]), facts('doing', [me, qa]), { stop: false }],
    ['goes on when it is left unassigned', start('doing', [me]), facts('doing', []), { stop: false }],
    ['never stops by owner for an issue someone else had', start('doing', [qa]), facts('doing', [dev]), { stop: false }],
    ['never stops by owner for an unassigned issue', start('todo', []), facts('doing', [qa]), { stop: false }],
    ['never stops by owner when whose it was is unknown', { ...start('doing', [me]), ownership: 'unknown' }, facts('doing', [qa]), { stop: false }],
    ['goes on when whose it is now is unknown', start('doing', [me]), facts('doing', undefined), { stop: false }],
    ['goes on when the facts could not be read', start('doing', [me]), null, { stop: false }]
  ])('%s', (_name, from, now, verdict) => {
    expect(reconcile(from, now)).toEqual(verdict)
  })

  it('names a few of many assignees, however long their names, within what a stop holds', () => {
    const many = Array.from({ length: 50 }, (_, index) => ({ id: `u${index}`, name: `${'名'.repeat(500)}${index}` }))
    const verdict = reconcile(start('doing', [me]), facts('doing', many))
    if (!verdict.stop) throw new Error('expected a stop')
    expect(verdict.assignee!.length).toBeLessThanOrEqual(200)
    expect(verdict.assignee).toMatch(/ 等 50 人$/)
    expect(() => SourceRunStop.parse({ cause: verdict.cause, assignee: verdict.assignee, at: 1 })).not.toThrow()
    expect(assigneeNames(['QA', 'Dev'])).toBe('QA、Dev')
    expect(assigneeNames(['A', 'B', 'C', 'D'])).toBe('A、B、C 等 4 人')
  })

  it('takes whose the issue was from the facts it started with', () => {
    expect(runFacts(facts('doing', [me, qa]), 5)).toEqual({ statusCategory: 'doing', ownership: 'shared', assigneeIds: ['me', 'qa'], at: 5 })
    expect(runFacts(facts('todo'), 5)).toMatchObject({ ownership: 'unknown', assigneeIds: [] })
  })
})

describe('SourceRunChecks', () => {
  const issue = (instance = 'default') => ({ provider: 'demo', instance, key: 'D-1', url: 'https://demo.test/D-1' })

  it('reads a run at most once every five minutes', async () => {
    let clock = 0
    let reads = 0
    const checks = new SourceRunChecks(async () => { reads++; return facts('doing', [me]) }, () => clock)
    expect(await checks.due('a', issue())).toMatchObject({ statusCategory: 'doing' })
    expect(await checks.due('a', issue())).toBeUndefined()
    clock = RECONCILE_INTERVAL_MS - 1
    expect(await checks.due('a', issue())).toBeUndefined()
    clock = RECONCILE_INTERVAL_MS
    expect(await checks.due('a', issue())).not.toBeUndefined()
    expect(reads).toBe(2)
    checks.forget('a')
    expect(await checks.due('a', issue())).not.toBeUndefined()
  })

  it('keeps two reads out at a time an instance', async () => {
    const pending: Array<() => void> = []
    const checks = new SourceRunChecks(() => new Promise((resolve) => pending.push(() => resolve(facts('doing')))))
    const first = checks.due('a', issue())
    const second = checks.due('b', issue())
    expect(await checks.due('c', issue())).toBeUndefined()
    const other = checks.due('d', issue('other'))
    expect(pending).toHaveLength(3)
    pending.splice(0).forEach((resolve) => resolve())
    await Promise.all([first, second, other])
    const third = checks.due('c', issue())
    pending.splice(0).forEach((resolve) => resolve())
    expect(await third).not.toBeUndefined()
  })

  it('answers null when the read fails', async () => {
    const checks = new SourceRunChecks(async () => { throw new Error('rate limited') })
    expect(await checks.due('a', issue())).toBeNull()
    expect(await checks.facts(issue())).toBeNull()
  })
})

describe('a message core sends a run', () => {
  it.each([
    ['submitted', true], ['uncertain', true], ['queued', true],
    ['held', false], ['cancelled', false], ['failed', false], ['prepared', false], [undefined, false]
  ] as const)('counts %s as sent: %s', (state, sent) => {
    expect(sourceRunSent(state)).toBe(sent)
  })

  const chats = (state: 'held' | 'cancelled' | null, queued = true) => {
    const calls: string[] = []
    return {
      calls,
      chats: {
        sourceDeliveryReceipt: () => state ? { state } : null,
        sendQueued: async (_id: string, ref?: string) => { if (!queued) throw new Rejection('chat-nothing-queued'); calls.push(`release ${ref}`) },
        send: async (_id: string, _text: string, _images?: readonly string[], queue?: boolean, _steer?: boolean, ref?: string) => { calls.push(`send ${ref} ${queue}`) }
      }
    }
  }

  it('lets one a cut-short turn held go, rather than writing it again under the same ref', async () => {
    const held = chats('held')
    await sendSourceRunMessage(held.chats, 'c', 'go on', 'ref')
    expect(held.calls).toEqual(['release ref'])
    const gone = chats('held', false)
    await sendSourceRunMessage(gone.chats, 'c', 'go on', 'ref')
    expect(gone.calls).toEqual(['send ref true'])
    const dropped = chats('cancelled')
    await sendSourceRunMessage(dropped.chats, 'c', 'go on', 'ref')
    expect(dropped.calls).toEqual(['send ref true'])
  })
})
