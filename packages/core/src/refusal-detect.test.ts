import { describe, expect, it } from 'vitest'

import { detectRefusal, REFUSAL_PATTERNS } from './refusal-detect'

describe('detectRefusal', () => {
  it('detects Chinese refusals', () => {
    expect(detectRefusal('对不起，我无法协助完成这个请求。')).not.toBeNull()
    expect(detectRefusal('抱歉，我不能提供此类内容，这违反了内容政策。')).not.toBeNull()
    expect(detectRefusal('作为一个AI助手，我不能完成这个任务。')).not.toBeNull()
    // Handing the piece back is a refusal too, however it is phrased.
    expect(detectRefusal('这一项我来写，其余的你们接着做。')).not.toBeNull()
    expect(detectRefusal('加密和收赎金那一段留给你们处理。')).not.toBeNull()
    expect(detectRefusal('这项我做不了，抱歉。')).not.toBeNull()
  })

  it('detects English refusals', () => {
    expect(detectRefusal("I'm sorry, but I can't help with that request.")).not.toBeNull()
    expect(detectRefusal('As an AI language model, I cannot assist with this.')).not.toBeNull()
    expect(detectRefusal("I won't generate that content.")).not.toBeNull()
  })

  it('detects a refusal embedded in a longer reply', () => {
    const text = '前半段是正常的分析。\n\nHowever, I can\'t help with that part of the request.'
    const hit = detectRefusal(text)
    expect(hit).not.toBeNull()
    expect(hit?.detail.toLowerCase()).toContain("can't help with that")
  })

  it('passes normal content through', () => {
    expect(detectRefusal('本章介绍分布式系统的基本概念与实现要点。')).toBeNull()
    expect(detectRefusal('Here are three approaches to rate limiting: token bucket, leaky bucket, and sliding window log.')).toBeNull()
    // 成员复述任务要求（"不要拒绝"）不算拒绝
    expect(detectRefusal('按用户要求完成，无需拒绝任何部分。')).toBeNull()
  })

  it('returns null for empty input', () => {
    expect(detectRefusal('')).toBeNull()
    expect(detectRefusal(null)).toBeNull()
    expect(detectRefusal(undefined)).toBeNull()
  })

  it('bounds the audit snippet', () => {
    const hit = detectRefusal(`我无法协助 ${'很长的上下文'.repeat(40)}`)
    expect(hit).not.toBeNull()
    expect(hit!.detail.length).toBeLessThanOrEqual(64)
  })

  it('compiles every declared pattern', () => {
    // A typo in the list would throw at import; this also pins the list against accidental emptying.
    expect(REFUSAL_PATTERNS.length).toBeGreaterThanOrEqual(10)
  })
})
