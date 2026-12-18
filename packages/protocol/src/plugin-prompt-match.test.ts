import { describe, expect, it } from 'vitest'
import { compilePromptPattern, promptMatcher, promptMatches, promptPatternMatches, promptPatternProblem } from './plugin-prompt-match'

// Each accepted pattern with texts it must and must not match, checked against RegExp's own answer.
const ACCEPTED: Array<[string, string[], string[]]> = [
  ['\\b[A-Z]{2,10}-\\d+\\b', ['fix ABC-123 now', 'PROJ-1'], ['abc-123', 'ABC-', 'XABC-1x', 'A-1']],
  ['#\\d+', ['see #42'], ['see #x']],
  ['^bug', ['bug in login'], ['a bug']],
  ['done$', ['all done'], ['done now']],
  ['(?:issue|ticket) \\d{1,6}', ['issue 12', 'ticket 999999'], ['issues 12', 'ticket x']],
  ['(feat|fix)\\(core\\)', ['fix(core): x'], ['chore(core)']],
  ['v\\d+(?:-beta)?\\b', ['v2', 'v2-beta'], ['vx']],
  ['https?://tracker\\.test/\\w+', ['https://tracker.test/ABC', 'http://tracker.test/1'], ['ftp://tracker.test/1']],
  ['[^\\s]+@example\\.com', ['me@example.com'], ['@example.com']],
  ['JIRA|LINEAR-\\d+', ['JIRA', 'LINEAR-5'], ['linear-5']],
  ['a.c', ['abc'], ['a\nc']],
  ['\\Bfoo', ['xfoo'], ['foo', ' foo']],
  ['x*y', ['y', 'xxy'], ['xxx']],
  ['[a-c]?\\d{3}', ['123', 'b123'], ['12']],
  ['工单\\d+', ['看看工单12'], ['工单']]
]

// The classic catastrophic patterns and everything else outside the subset, by what is named.
const REFUSED: Array<[string, string]> = [
  ['(a+)+$', 'plain text, not +'],
  ['(a|aa)+', 'quantifier other than ? cannot apply to a group'],
  ['(a|a?)+', 'plain text, not ?'],
  ['(.*a){20}', 'plain text, not .'],
  ['^(\\w+\\s?)*$', 'plain text, not classes'],
  ['(x+x+)+y', 'plain text, not +'],
  ['(\\d+)\\1', 'plain text, not classes'],
  ['(a)\\1', 'backreferences'],
  ['\\k<x>', 'backreferences'],
  ['foo(?=bar)', 'lookahead'],
  ['foo(?!bar)', 'lookahead'],
  ['(?<=a)b', 'lookbehind'],
  ['(?<!a)b', 'lookbehind'],
  ['(?<name>a)', 'named groups'],
  ['((a))', 'nested'],
  ['a{1,1000}', 'at most 100'],
  ['a**', 'cannot follow another quantifier'],
  ['*a', 'nothing to repeat'],
  ['a{2', 'repetition such as'],
  ['\\bx\\b+', 'cannot apply to an anchor'],
  ['\\p{L}', 'not supported'],
  ['a*', 'every message would match'],
  ['abc|', 'every message would match'],
  ['', 'empty'],
  ['x'.repeat(101), 'longer than 100'],
  ['[a', 'not closed'],
  ['(ab', 'not closed'],
  ['ab)', 'no ( before it'],
  ['[z-a]', 'out of order'],
  ['a|b|c|d|e|f|g|h|i', 'at most 8 alternatives'],
  ['\\d{100}\\d{100}\\d{100}', 'too large']
]

describe('prompt context patterns', () => {
  it.each(ACCEPTED)('accepts %s and matches as RegExp would', (pattern, hits, misses) => {
    expect(promptPatternProblem(pattern)).toBeNull()
    const program = compilePromptPattern(pattern)
    const regexp = new RegExp(pattern)
    for (const text of hits) {
      expect(promptPatternMatches(program, text), text).toBe(true)
      expect(regexp.test(text), text).toBe(true)
    }
    for (const text of misses) {
      expect(promptPatternMatches(program, text), text).toBe(false)
      expect(regexp.test(text), text).toBe(false)
    }
  })

  it.each(REFUSED)('refuses %s, naming why', (pattern, named) => {
    expect(promptPatternProblem(pattern)).toContain(named)
    expect(() => compilePromptPattern(pattern)).toThrow()
  })

  it('stays linear where backtracking would not: a long run that never completes the match', () => {
    const program = compilePromptPattern('\\d+\\d+\\d+\\d+x')
    const started = performance.now()
    expect(promptPatternMatches(program, '1'.repeat(4000))).toBe(false)
    expect(performance.now() - started).toBeLessThan(500)
  })
})

describe('prompt context matching', () => {
  it('matches keywords as case-insensitive substrings and a pattern as written', () => {
    const matcher = promptMatcher({ keywords: ['Deploy', '工单'], pattern: '\\bOPS-\\d+' })
    const check = (text: string) => promptMatches(matcher, text, () => text.toLowerCase())
    expect(check('please DEPLOY it')).toBe(true)
    expect(check('看下这个工单')).toBe(true)
    expect(check('see OPS-12')).toBe(true)
    expect(check('see ops-12')).toBe(false)
    expect(check('nothing here')).toBe(false)
  })

  it('lowers the message only when a keyword needs it', () => {
    let lowered = 0
    const lower = () => { lowered += 1; return 'x' }
    expect(promptMatches(promptMatcher({ pattern: 'X' }), 'X', lower)).toBe(true)
    expect(lowered).toBe(0)
  })
})
