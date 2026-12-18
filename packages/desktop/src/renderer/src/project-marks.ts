import { projectColor, projectColorKey, type ProjectColor } from './project-colors'
import { projectFolderName } from './project-names'
import { setPreference, usePreferences, type ProjectMark } from './preferences'

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const VOWEL = /[AEIOUY]/

// The letters a person would pick: the first and last words' initials, or a word's first two
// letters ("todo-web" TW, "CodePilot" CP, "orca" OR); a CJK name gives one character, as wide as two letters.
// When another project shows those already, the name's other letters stand in, consonants first.
export function suggestProjectMonogram(name: string, taken: ReadonlySet<string> = new Set()): string {
  // camelCase counts as words: CodePilot is Code and Pilot.
  const spaced = name.normalize('NFKC').replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
  const words = (spaced.match(/[\p{L}\p{N}]+/gu) ?? []).map((word) => Array.from(word.toUpperCase()))
  const [first, ...rest] = words
  const lead = first?.[0]
  if (!first || !lead) return '?'
  const later = first.slice(1)
  const candidates = CJK.test(lead)
    ? [lead, ...later.filter((glyph) => CJK.test(glyph)), ...rest.map((word) => word[0] ?? '')]
    : [
        ...(rest.length > 0 ? rest.toReversed().map((word) => lead + (word[0] ?? '')) : []),
        lead + (later[0] ?? ''),
        ...later.filter((glyph) => /\p{L}/u.test(glyph) && !VOWEL.test(glyph)).map((glyph) => lead + glyph),
        ...later.map((glyph) => lead + glyph),
        ...rest.map((word) => (word[0] ?? '') + (word[1] ?? '')),
        lead
      ]
  const valid = candidates.filter((candidate) => candidate !== '')
  return valid.find((candidate) => !taken.has(candidate)) ?? valid[0] ?? '?'
}

// Letters are handed out once and kept, oldest project first, so a project added later never
// relabels the ones the user already knows. Renaming one redraws its letters.
export function assignProjectMarks(paths: readonly string[]): void {
  const { projectMarks, projectNames } = usePreferences.getState()
  const next: Record<string, ProjectMark> = { ...projectMarks }
  let changed = false
  for (const path of paths) {
    const key = projectColorKey(path)
    const name = projectNames[key] ?? projectFolderName(path)
    const mark = next[key]
    if (mark?.name === name) continue
    const others = Object.entries(next).filter(([other]) => other !== key)
    const taken = new Set(others.map(([, entry]) => entry.text))
    next[key] = { name, text: suggestProjectMonogram(name, taken) }
    changed = true
  }
  if (changed) setPreference('projectMarks', next)
}

// The colour is the one phones show too: the user's pick, else the project's default.
export function useProjectMark(path: string): { text: string; color: ProjectColor } {
  const key = projectColorKey(path)
  const mark = usePreferences((state) => state.projectMarks[key])
  const color = usePreferences((state) => projectColor(path, state.projectColors))
  const name = usePreferences((state) => state.projectNames[key] ?? projectFolderName(path))
  return { text: mark?.text ?? suggestProjectMonogram(name), color }
}
