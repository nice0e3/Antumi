// Translating an agent's reply into the user's language, as the desktop does (its translation.ts):
// the conversation's agent does it on its smallest model, on request or, with auto-translate on,
// when the reply comes on screen.

// What a reply can be put into, by its BCP 47 tag, and each language's name in itself.
export const TRANSLATE_LANGUAGES: string[] = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko']

export function languageName(tag: string): string {
  if (tag === 'zh-TW') return '繁體中文'
  if (tag === 'en') return 'English'
  if (tag === 'ja') return '日本語'
  if (tag === 'ko') return '한국어'
  return '简体中文'
}

export function translateLanguageOf(saved: string | null): string {
  return saved !== null && TRANSLATE_LANGUAGES.indexOf(saved) >= 0 ? saved : 'zh-CN'
}

function count(text: string, pattern: RegExp): number {
  const found = text.match(pattern)
  return found === null ? 0 : found.length
}

// Whether a reply is mostly in another language than `to`, by its letters: Han characters,
// Japanese kana, Hangul, or Latin words. Code, paths and links say nothing of the language, and
// too little prose to tell is not foreign.
export function needsTranslation(text: string, to: string): boolean {
  const prose = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/(?:~|\.{1,2})?\/[\w./-]+/g, ' ')
  // Han (with extension A and compatibility ideographs), kana, and Hangul with its jamo.
  const han = count(prose, /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g)
  const kana = count(prose, /[\u3040-\u30ff\u31f0-\u31ff]/g)
  const hangul = count(prose, /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/g)
  // A word, not a letter, weighs as much as a Han character does.
  const latin = count(prose, /[A-Za-z]{2,}/g)
  const total = han + kana + hangul + latin
  if (total < 8) return false
  if (to === 'ja') return kana / total < 0.05
  if (to === 'ko') return hangul / total < 0.3
  if (to === 'en') return latin / total < 0.6
  return (han - kana) / total < 0.5 || kana / total > 0.1
}

// One translation of one reply into one language.
export interface TranslationState {
  // pending, done or failed
  state: string
  text: string
  // The model that translated it; '' for the agent's default.
  model: string
  error: string
}

export function translationKey(conversationId: string, itemKey: string, to: string): string {
  return `${conversationId}\n${itemKey}\n${to}`
}
