import { describe, expect, it } from 'vitest'
import {
  applyHotwords,
  cleanTranscriptSegment,
  isHallucinationText,
  mergeSegmentWithPrefix,
  parseHotwords,
  stripSenseVoiceTags
} from './voice-text-merger'

describe('voice-text-merger', () => {
  it('strips SenseVoice metadata tags cleanly while preserving punctuation', () => {
    expect(stripSenseVoiceTags('<|zh|><|NEUTRAL|><|Speech|><|withitn|>帮我检查一下这个 PR。')).toBe('帮我检查一下这个 PR。')
  })

  it('filters boilerplate hallucinations unconditionally and short replies only at very low volume', () => {
    expect(isHallucinationText('谢谢观看。', 0.2)).toBe(true)
    expect(isHallucinationText('Thanks for watching.', 0.2)).toBe(true)
    expect(isHallucinationText('   ，，。  ')).toBe(true)
    expect(isHallucinationText('Thank you.', 0.12)).toBe(false)
    expect(isHallucinationText('bye', 0.12)).toBe(false)
    expect(isHallucinationText('Thank you.', 0.015)).toBe(true)
    expect(isHallucinationText('bye', 0.015)).toBe(true)
    expect(isHallucinationText('帮我把输入框加上语音功能。', 0.01)).toBe(false)
  })

  it('applies hotword replacements with ASCII word boundaries and Chinese exact matching', () => {
    const rules = parseHotwords(`
      # comments ignored
      SST => STT
      TPR -> 提 PR
      反重力 => Antigravity
    `)
    expect(applyHotwords('里面的 sst 模型和 ASST 还有 TPR，以及反重力。', rules)).toBe('里面的 STT 模型和 ASST 还有 提 PR，以及Antigravity。')
  })

  it('cleans and merges consecutive segments smoothly across Chinese and English boundaries', () => {
    const rules = parseHotwords('SST => STT')
    const cleaned = cleanTranscriptSegment('<|zh|><|withitn|>里面的 SST 模型，，很好用。。', {
      filterHallucinations: true,
      hotwords: rules
    })
    expect(cleaned).toBe('里面的 STT 模型，很好用。')

    expect(mergeSegmentWithPrefix('', '，你好世界。')).toBe('你好世界。')
    expect(mergeSegmentWithPrefix('你好，', '，帮我查一下。')).toBe('帮我查一下。')
    expect(mergeSegmentWithPrefix('Fix the', 'bug now.')).toBe(' bug now.')
    expect(mergeSegmentWithPrefix('Fix the ', 'bug now.')).toBe('bug now.')
    expect(mergeSegmentWithPrefix('第一步完成。', '第二步继续。')).toBe('第二步继续。')
  })

  it('normalizes half-width punctuation and stray spaces in Chinese transcripts without harming English or URLs', () => {
    expect(cleanTranscriptSegment('你认为怎么样呢? 然后你能帮我就是优化这个语音吗? 如果可以的话。', {
      filterHallucinations: true,
      hotwords: []
    })).toBe('你认为怎么样呢？然后你能帮我就是优化这个语音吗？如果可以的话。')

    expect(cleanTranscriptSegment('好的! 我看看, 注意: 这里。', {
      filterHallucinations: true,
      hotwords: []
    })).toBe('好的！我看看，注意：这里。')

    expect(cleanTranscriptSegment('What? Check https://example.com:8080/a?b=1 and v3.14, ok!', {
      filterHallucinations: true,
      hotwords: []
    })).toBe('What? Check https://example.com:8080/a?b=1 and v3.14, ok!')
  })
})
