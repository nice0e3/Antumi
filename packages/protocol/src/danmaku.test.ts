import { describe, expect, it } from 'vitest'
import { danmakuPersonaKey, danmakuTemplateOk, DanmakuCorpusInfo, DanmakuPersonaKey, fillDanmakuTemplate } from './danmaku'

const values = { title: '登录重构', actor: 'Claude', step: '跑测试', done: '改路由', min: '3', extra: '2/4' }

describe('danmaku templates', () => {
  it('fills the placeholders and leaves other braces alone', () => {
    expect(fillDanmakuTemplate('{actor} 刚搞定「{done}」，转头盯上「{step}」', values)).toBe('Claude 刚搞定「改路由」，转头盯上「跑测试」')
    expect(fillDanmakuTemplate('{title} {title} {nope}', values)).toBe('登录重构 登录重构 {nope}')
  })

  it('takes a line only when every brace is a placeholder', () => {
    expect(danmakuTemplateOk('没有占位符也行')).toBe(true)
    expect(danmakuTemplateOk('「{title}」跑了 {min} 分钟')).toBe(true)
    expect(danmakuTemplateOk('{task} 完成了')).toBe(false)
    expect(danmakuTemplateOk('空的 {} 不行')).toBe(false)
  })
})

describe('danmakuPersonaKey', () => {
  it('is the same for the same persona however it is spaced, and differs between personas', () => {
    const key = danmakuPersonaKey('武侠说书人，列位看官')
    expect(DanmakuPersonaKey.safeParse(key).success).toBe(true)
    expect(danmakuPersonaKey('  武侠说书人，列位看官 \n')).toBe(key)
    expect(danmakuPersonaKey('电竞解说')).not.toBe(key)
    expect(danmakuPersonaKey('   ')).toBe('')
  })
})

describe('DanmakuCorpusInfo', () => {
  it('counts every tone', () => {
    const info = { dir: '/x', totalBytes: 0, totalLines: 0, entries: [] }
    expect(DanmakuCorpusInfo.safeParse({ ...info, byTone: { roast: 0, encourage: 0, custom: 0 } }).success).toBe(true)
    expect(DanmakuCorpusInfo.safeParse({ ...info, byTone: { roast: 0 } }).success).toBe(false)
  })
})
