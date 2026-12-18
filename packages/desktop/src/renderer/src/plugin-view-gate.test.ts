import { describe, expect, it } from 'vitest'
import { ViewGate } from './plugin-view-gate'

const deferred = () => { let done!: () => void; const promise = new Promise<void>((resolve) => { done = resolve }); return { promise, done } }

describe('the calls made for one plugin\'s views', () => {
  it('lets two run at once and holds the rest until a slot frees, in order', async () => {
    const gate = new ViewGate()
    const started: string[] = []
    const holds = ['a', 'b', 'c', 'd'].map(() => deferred())
    const runs = ['a', 'b', 'c', 'd'].map((name, index) => gate.run('p.one', async () => { started.push(name); await holds[index]?.promise; return name }))
    await Promise.resolve(); await Promise.resolve()
    expect(started).toEqual(['a', 'b'])
    holds[0]?.done()
    await runs[0]
    await Promise.resolve()
    expect(started).toEqual(['a', 'b', 'c'])
    holds[1]?.done(); holds[2]?.done(); holds[3]?.done()
    expect(await Promise.all(runs)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('counts each plugin on its own', async () => {
    const gate = new ViewGate()
    const hold = deferred()
    const started: string[] = []
    const runs = ['p.one', 'p.one', 'p.two'].map((plugin, index) => gate.run(plugin, async () => { started.push(`${plugin}${index}`); await hold.promise }))
    await Promise.resolve()
    expect(started).toEqual(['p.one0', 'p.one1', 'p.two2'])
    hold.done()
    await Promise.all(runs)
  })

  it('drops a call whose surface went while it waited, and frees the slot when one fails', async () => {
    const gate = new ViewGate()
    const hold = deferred()
    const first = gate.run('p.one', () => hold.promise)
    const second = gate.run('p.one', () => Promise.reject(new Error('boom')))
    let called = false
    const third = gate.run('p.one', async () => { called = true; return 1 }, () => true)
    hold.done()
    await first
    await expect(second).rejects.toThrow('boom')
    expect(await third).toBeNull()
    expect(called).toBe(false)
    expect(await gate.run('p.one', async () => 'free')).toBe('free')
  })
})
