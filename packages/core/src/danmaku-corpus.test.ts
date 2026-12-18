import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DANMAKU_TONES, MAX_DANMAKU_CORPUS_LINES } from '@antumi/protocol'
import { DanmakuCorpusStore } from './danmaku-corpus'

const tempDirs: string[] = []

async function makeStore(now?: () => number): Promise<{ store: DanmakuCorpusStore; dir: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-danmaku-corpus-'))
  tempDirs.push(dir)
  return { store: new DanmakuCorpusStore(dir, now), dir }
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

const line = (text: string, extra: { persona?: string; kind?: 'progress' | 'completed' } = {}) => ({ text, variant: 'chatter' as const, locale: 'zh-CN' as const, ...extra })

describe('DanmakuCorpusStore', () => {
  it('dedupes within a tone by text and persona, and counts every tone', async () => {
    const { store } = await makeStore()
    expect(await store.append('roast', [line('{actor} 又在摸鱼'), line('{actor} 又在摸鱼'), line('{title} 起飞', { kind: 'progress' })])).toEqual({ added: 2, total: 2 })
    expect(await store.append('roast', [line('{ACTOR} 又在摸鱼')])).toEqual({ added: 0, total: 2 })
    expect(await store.append('custom', [line('客官 {step}', { persona: 'aaaaaaaa' }), line('客官 {step}', { persona: 'bbbbbbbb' })])).toEqual({ added: 2, total: 2 })
    expect(await store.append('encourage', [line('{title} 稳了')])).toEqual({ added: 1, total: 1 })

    const info = await store.inspect()
    expect(info.byTone).toEqual({ roast: 2, encourage: 1, custom: 2 })
    expect(Object.keys(info.byTone).sort()).toEqual([...DANMAKU_TONES].sort())
    expect(info.totalLines).toBe(5)
    expect(info.totalBytes).toBeGreaterThan(0)
    expect(info.entries).toHaveLength(5)
    expect(info.entries.find((entry) => entry.text === '{title} 起飞')).toMatchObject({ tone: 'roast', kind: 'progress' })
  })

  it('keeps the newest lines of a tone, newest first, and touches no other tone', async () => {
    let clock = 1_000
    const { store, dir } = await makeStore(() => clock)
    await store.append('encourage', [line('别的语气')])
    for (let batch = 0; batch < 5; batch++) {
      clock += 1_000
      const { total } = await store.append('roast', Array.from({ length: 100 }, (_, i) => line(`第 ${batch * 100 + i} 条`)))
      expect(total).toBe(Math.min((batch + 1) * 100, MAX_DANMAKU_CORPUS_LINES))
    }
    const roast = await store.inspect({ tone: 'roast' })
    expect(roast.byTone).toMatchObject({ roast: MAX_DANMAKU_CORPUS_LINES, encourage: 1 })
    expect(roast.entries).toHaveLength(MAX_DANMAKU_CORPUS_LINES)
    expect(roast.entries[0]?.text).toBe('第 499 条')
    expect(roast.entries.at(-1)?.text).toBe('第 100 条')
    expect((await store.inspect({ tone: 'roast', limit: 3 })).entries.map((entry) => entry.text)).toEqual(['第 499 条', '第 498 条', '第 497 条'])
    expect((await store.inspect({ tone: 'encourage' })).entries.map((entry) => entry.text)).toEqual(['别的语气'])
    expect((await readdir(dir)).sort()).toEqual(['encourage.json', 'roast.json'])
  })

  it('narrows custom lines to one persona and leaves other tones alone', async () => {
    const { store } = await makeStore()
    await store.append('custom', [line('甲的台词', { persona: 'aaaaaaaa' }), line('乙的台词', { persona: 'bbbbbbbb' }), line('谁的都不是')])
    await store.append('roast', [line('毒舌')])
    const mine = await store.inspect({ persona: 'aaaaaaaa' })
    expect(mine.entries.map((entry) => entry.text).sort()).toEqual(['毒舌', '甲的台词'].sort())
    expect(mine.byTone.custom).toBe(3)
    expect((await store.inspect({ tone: 'custom', persona: 'bbbbbbbb' })).entries.map((entry) => entry.text)).toEqual(['乙的台词'])
  })

  it('clears one tone or all, and reads a damaged file as empty', async () => {
    const { store, dir } = await makeStore()
    await store.append('roast', [line('一')])
    await store.append('custom', [line('二')])
    expect((await store.clear('roast')).byTone).toEqual({ roast: 0, encourage: 0, custom: 1 })
    await writeFile(path.join(dir, 'encourage.json'), '{not json')
    const cleared = await store.clear()
    expect(cleared).toMatchObject({ totalLines: 0, totalBytes: 0, entries: [] })
    expect(await store.append('encourage', [line('三')])).toEqual({ added: 1, total: 1 })
  })
})
