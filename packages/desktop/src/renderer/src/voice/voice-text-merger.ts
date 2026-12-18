export type HotwordRule = {
  from: string
  to: string
  asciiWord: boolean
}

// Unambiguous subtitle/caption boilerplate produced by ASR models on background noise.
const HALLUCINATION_EXACT = new Set([
  '谢谢观看',
  '谢谢收看',
  '感谢观看',
  '感谢收看',
  '请不吝点赞',
  '订阅本频道',
  '字幕由社区提供',
  '中文字幕',
  'thanks for watching',
  'thank you for watching',
  'amara.org',
  'subtitles by the amara.org community'
])

// Short real replies that Whisper/ASR also hallucinates on near-silent segments;
// drop them only when the whole segment consists of such a phrase AND its peak volume is very low.
const LOW_VOLUME_HALLUCINATION_EXACT = new Set([
  'thank you',
  'thanks',
  'you',
  'bye',
  'goodbye',
  '谢谢'
])

export const LOW_VOLUME_HALLUCINATION_RMS = 0.035

const HALLUCINATION_PATTERNS = [
  /^字幕(由|制作|组)/,
  /^请(点赞|订阅|关注)/,
  /^thank(s|\s+you)\s+for\s+(watching|listening)\.?$/i,
  /^subtitles?\s+by\s+/i
]

const SENSE_VOICE_TAG_RE = /<\|[^|<>]+\|>/g
const ASCII_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/
const ASCII_TAIL_RE = /[A-Za-z0-9]$/
const ASCII_HEAD_RE = /^[A-Za-z0-9]/
const LEADING_STRAY_PUNCT_RE = /^[,，、;；。.!！?？:：]+/
const TERMINAL_PUNCT_RE = /[。！？.!?\n]$/
const PAUSE_PUNCT_RE = /[，,、；;：:]$/

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function stripSenseVoiceTags(text: string): string {
  return text.replace(SENSE_VOICE_TAG_RE, '').replace(/\s+/g, ' ').trim()
}

// Returns the peak 32 ms frame RMS of an audio segment so hallucination filtering can tell
// near-silent phantom phrases ("Thank you", "bye") apart from real spoken replies.
export function segmentPeakRms(samples: Float32Array, frameSize = 512): number {
  if (samples.length === 0) return 0
  let peak = 0
  for (let start = 0; start < samples.length; start += frameSize) {
    const end = Math.min(samples.length, start + frameSize)
    let sum = 0
    for (let i = start; i < end; i++) {
      const sample = samples[i] ?? 0
      sum += sample * sample
    }
    const rms = Math.sqrt(sum / (end - start))
    if (rms > peak) peak = rms
  }
  return peak
}

export function isHallucinationText(text: string, peakRms?: number): boolean {
  const cleaned = text.trim()
  if (!cleaned) return true
  const stripped = cleaned.replace(/[.,!?;:，。！？；：、\s"'“”‘’()（）[\]【】…—-]+/g, '')
  if (!stripped) return true
  const lower = cleaned.replace(/[.!?。！？]+$/g, '').trim().toLowerCase()
  if (HALLUCINATION_EXACT.has(lower)) return true
  if (HALLUCINATION_PATTERNS.some((pattern) => pattern.test(cleaned))) return true
  if (LOW_VOLUME_HALLUCINATION_EXACT.has(lower)) {
    return peakRms !== undefined && peakRms < LOW_VOLUME_HALLUCINATION_RMS
  }
  return false
}

// Parses user hotword mappings (`SST => STT`, `TPR -> 提 PR`, or `错词 = 正确词`).
export function parseHotwords(raw: string): HotwordRule[] {
  const rules: HotwordRule[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const match = trimmed.match(/^(.+?)\s*(?:=>|->|→|=|:|：)\s*(.+)$/)
    if (!match) continue
    const from = match[1]?.trim() ?? ''
    const to = match[2]?.trim() ?? ''
    if (!from || !to || from === to) continue
    rules.push({ from, to, asciiWord: ASCII_TOKEN_RE.test(from) })
  }
  // Longer phrases first so multi-word fixes win over single-word ones.
  return rules.sort((a, b) => b.from.length - a.from.length)
}

export function applyHotwords(text: string, rules: readonly HotwordRule[]): string {
  let out = text
  for (const rule of rules) {
    if (rule.asciiWord) {
      const pattern = new RegExp(`(?<![A-Za-z0-9_])${escapeRegex(rule.from)}(?![A-Za-z0-9_])`, 'gi')
      out = out.replace(pattern, rule.to)
    } else {
      out = out.split(rule.from).join(rule.to)
    }
  }
  return out
}

const CJK_HALF_PUNCT_MAP: Record<string, string> = {
  '?': '？',
  '!': '！',
  ',': '，',
  ';': '；',
  ':': '：'
}

// SenseVoice often emits half-width `? ` or `! ` after Chinese characters; normalize CJK-adjacent
// punctuation and stray spaces while keeping English sentences, URLs, and decimals untouched.
export function normalizeCjkPunctuation(text: string): string {
  return text
    .replace(/([\u4e00-\u9fff])([?!,;:](?=\s|$|[\u4e00-\u9fff]))/g, (_m, han: string, punct: string) => `${han}${CJK_HALF_PUNCT_MAP[punct] ?? punct}`)
    .replace(/([\u4e00-\u9fff])\s+([。！？，；：、])/g, '$1$2')
    .replace(/([。！？，；：、])\s+([\u4e00-\u9fff])/g, '$1$2')
}

export function normalizeDuplicatePunctuation(text: string): string {
  return normalizeCjkPunctuation(text)
    .replace(/([，,；;：:、])\1+/g, '$1')
    .replace(/([。！？!?])\1+/g, '$1')
    .replace(/[，,]\s*([。！？.!?])/g, '$1')
    .trim()
}

export function cleanTranscriptSegment(
  raw: string,
  options: { filterHallucinations: boolean; hotwords: readonly HotwordRule[]; peakRms?: number }
): string {
  let text = stripSenseVoiceTags(raw)
  if (!text) return ''
  if (options.filterHallucinations && isHallucinationText(text, options.peakRms)) return ''
  if (options.hotwords.length > 0) text = applyHotwords(text, options.hotwords)
  return normalizeDuplicatePunctuation(text)
}

// Joins a newly transcribed sentence cleanly onto existing text before the cursor:
// avoids duplicate punctuation, strips stray leading commas, and spaces adjacent ASCII words.
export function mergeSegmentWithPrefix(prefix: string, rawSegment: string): string {
  const segment = rawSegment.trim()
  if (!segment) return ''
  if (!prefix) return segment.replace(LEADING_STRAY_PUNCT_RE, '').trim()

  const trimmedPrefix = prefix.trimEnd()
  if (!trimmedPrefix) return segment.replace(LEADING_STRAY_PUNCT_RE, '').trim()

  let next = segment
  if (TERMINAL_PUNCT_RE.test(trimmedPrefix) || PAUSE_PUNCT_RE.test(trimmedPrefix)) {
    next = next.replace(LEADING_STRAY_PUNCT_RE, '').trim()
  }
  if (!next) return ''

  const alreadyHasSpace = /\s$/.test(prefix)
  if (!alreadyHasSpace && ASCII_TAIL_RE.test(trimmedPrefix) && ASCII_HEAD_RE.test(next)) {
    return ` ${next}`
  }
  return next
}
