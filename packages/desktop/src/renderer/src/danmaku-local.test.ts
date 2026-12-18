import { describe, expect, it } from 'vitest'
import { danmakuPersonaKey, type DanmakuCorpusEntry } from '@antumi/protocol'
import type { DanmakuActivity } from './danmaku-events'
import { fillDanmakuLine, LocalDanmakuBank } from './danmaku-local'

const ACTIVITY: DanmakuActivity = {
  key: 'task:1',
  mode: 'task',
  title: '登录重构',
  agent: 'claude',
  actor: 'Claude',
  action: '运行 vitest',
  state: 'running',
  elapsedSec: 300,
  target: { kind: 'task', id: '1' },
  isCurrent: true
}

const PERSONA = danmakuPersonaKey('武侠说书人')

function entry(text: string, overrides: Partial<DanmakuCorpusEntry> = {}): DanmakuCorpusEntry {
  return { text, variant: 'chatter', tone: 'roast', locale: 'zh-CN', createdAt: 1, ...overrides }
}

describe('fillDanmakuLine', () => {
  it('fills every placeholder from the activity and the step just done', () => {
    expect(fillDanmakuLine('{actor}：「{title}」{step}，刚完成 {done}，{min} 分钟', ACTIVITY, ['改 auth.ts'], 'zh-CN'))
      .toBe('Claude：「登录重构」运行 vitest，刚完成 改 auth.ts，5 分钟')
  })

  it('leaves no placeholder in a built-in line', () => {
    const bank = new LocalDanmakuBank()
    for (const kind of ['started', 'progress', 'round', 'nudge', 'completed', 'awaiting', 'failed'] as const) {
      for (let i = 0; i < 20; i++) {
        const draft = bank.pick({ tone: 'roast', persona: '' }, kind, { ...ACTIVITY, extra: 'R2/3' }, 'en')
        expect(fillDanmakuLine(draft.template, { ...ACTIVITY, extra: 'R2/3' }, [], 'en')).not.toMatch(/[{}]/)
      }
    }
  })
})

describe('LocalDanmakuBank saved lines', () => {
  it('plays only lines of the same locale and tone', () => {
    const bank = new LocalDanmakuBank()
    bank.replaceSavedCorpus([
      entry('中文吐槽'),
      entry('English roast', { locale: 'en' }),
      entry('加油加油', { tone: 'encourage' })
    ])
    expect(bank.savedFor({ tone: 'roast', persona: '' }, 'progress', ACTIVITY, 'zh-CN').map((each) => each.text)).toEqual(['中文吐槽'])
    expect(bank.savedFor({ tone: 'roast', persona: '' }, 'progress', ACTIVITY, 'en').map((each) => each.text)).toEqual(['English roast'])
  })

  it('plays a custom line only for the persona it was written for, and none without a persona', () => {
    const bank = new LocalDanmakuBank()
    bank.replaceSavedCorpus([
      entry('列位看官', { tone: 'custom', persona: PERSONA }),
      entry('掐指一算', { tone: 'custom', persona: danmakuPersonaKey('赛博算命') }),
      entry('无主之言', { tone: 'custom' })
    ])
    expect(bank.savedFor({ tone: 'custom', persona: PERSONA }, 'nudge', ACTIVITY, 'zh-CN').map((each) => each.text)).toEqual(['列位看官'])
    expect(bank.savedFor({ tone: 'custom', persona: '' }, 'nudge', ACTIVITY, 'zh-CN')).toEqual([])
  })

  it('plays a line where it was written for, or anywhere in between if it says nothing', () => {
    const bank = new LocalDanmakuBank()
    bank.replaceSavedCorpus([
      entry('通用', {}),
      entry('又推进了', { kind: 'progress' }),
      entry('完工啦', { kind: 'completed' })
    ])
    const texts = (kind: 'progress' | 'nudge' | 'completed') =>
      bank.savedFor({ tone: 'roast', persona: '' }, kind, ACTIVITY, 'zh-CN').map((each) => each.text).sort()
    expect(texts('progress')).toEqual(['又推进了', '通用'].sort())
    expect(texts('nudge')).toEqual(['通用'])
    expect(texts('completed')).toEqual(['完工啦'])
  })

  it('skips a line the activity has nothing to fill, or one with braces that are no placeholder', () => {
    const bank = new LocalDanmakuBank()
    bank.replaceSavedCorpus([entry('进入 {extra} 了'), entry('{oops} 坏了'), entry('「{title}」好了')])
    expect(bank.savedFor({ tone: 'roast', persona: '' }, 'progress', ACTIVITY, 'zh-CN').map((each) => each.text)).toEqual(['「{title}」好了'])
  })

  it('mixes saved lines with built-in ones and falls back to built-in when none fit', () => {
    const bank = new LocalDanmakuBank()
    bank.replaceSavedCorpus([entry('只给英文的', { locale: 'en' })])
    const picks = Array.from({ length: 6 }, () => bank.pick({ tone: 'roast', persona: '' }, 'progress', ACTIVITY, 'zh-CN').template)
    expect(picks).not.toContain('只给英文的')

    bank.replaceSavedCorpus([entry('攒下的一句')])
    const mixed = Array.from({ length: 6 }, () => bank.pick({ tone: 'roast', persona: '' }, 'progress', ACTIVITY, 'zh-CN').template)
    expect(mixed).toContain('攒下的一句')
    expect(mixed.some((each) => each !== '攒下的一句')).toBe(true)
  })
})
