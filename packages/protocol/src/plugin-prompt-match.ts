// What decides whether a plugin's promptContext is asked about a message (docs/PLUGIN-SYSTEM-PLAN.md,
// 发送前补充上下文). It runs on core's main thread for every message a person sends, so a pattern is
// never handed to RegExp, whose backtracking makes even `\d+x` quadratic over a search: it is parsed
// into a small subset and run by the lockstep matcher below, which visits each character once per
// state. promptPatternProblem refuses what the subset does not hold, naming the construct.

export const PROMPT_PATTERN_MAX_LENGTH = 100
// Only the start of a long message is looked at.
export const PROMPT_MATCH_CHARS = 4000
const MAX_REPEAT = 100
const MAX_BRANCHES = 8
// States once repetitions are written out: the matcher's work is this many per character at most.
const MAX_STATES = 256

type CharTest = (code: number) => boolean
type Assertion = (text: string, at: number) => boolean
type Term =
  | { kind: 'atom'; test: CharTest; min: number; max: number }
  | { kind: 'assert'; test: Assertion }
  | { kind: 'group'; options: CharTest[][]; optional: boolean }
type Node =
  | { kind: 'char'; test: CharTest; next: number }
  | { kind: 'split'; a: number; b: number }
  | { kind: 'assert'; test: Assertion; next: number }
  | { kind: 'match' }
export type PromptPattern = { readonly nodes: readonly Node[]; readonly start: number }

const isDigit: CharTest = (c) => c >= 48 && c <= 57
const isWord: CharTest = (c) => isDigit(c) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95
// JavaScript's \s.
const isSpace: CharTest = (c) => (c >= 9 && c <= 13) || c === 32 || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff
const isLineEnd: CharTest = (c) => c === 10 || c === 13 || c === 0x2028 || c === 0x2029
const not = (test: CharTest): CharTest => (c) => !test(c)
const literal = (code: number): CharTest => (c) => c === code
const wordAt = (text: string, at: number) => at >= 0 && at < text.length && isWord(text.charCodeAt(at))
const boundary: Assertion = (text, at) => wordAt(text, at - 1) !== wordAt(text, at)
const CLASS_ESCAPES: Record<string, CharTest> = { d: isDigit, D: not(isDigit), w: isWord, W: not(isWord), s: isSpace, S: not(isSpace) }
const CONTROL_ESCAPES: Record<string, number> = { n: 10, t: 9, r: 13, f: 12, v: 11 }
const SPECIAL = new Set([...'\\^$.|?*+()[]{}'])

class Refused extends Error {}

// The pattern as branches of terms, or what in it is outside the subset.
function parse(pattern: string): Term[][] {
  let at = 0
  const peek = () => pattern[at]
  const escapedLiteral = (): number => {
    // After a backslash: a control character or a punctuation mark taken as itself.
    const ch = pattern[at]
    if (ch === undefined) throw new Refused('a pattern cannot end with a backslash')
    if (/[1-9]/.test(ch) || ch === 'k') throw new Refused(`backreferences (\\${ch}) are not allowed`)
    const control = CONTROL_ESCAPES[ch]
    if (control !== undefined) { at += 1; return control }
    if (/[A-Za-z0-9_]/.test(ch)) throw new Refused(`the escape \\${ch} is not supported`)
    at += 1
    return ch.charCodeAt(0)
  }
  const classAtom = (): CharTest => {
    // At the character after [.
    const negated = peek() === '^'
    if (negated) at += 1
    const parts: CharTest[] = []
    const single = (): { code: number } | { test: CharTest } => {
      const ch = pattern[at]
      if (ch === undefined) throw new Refused('a character class is not closed')
      at += 1
      if (ch !== '\\') return { code: ch.charCodeAt(0) }
      const name = pattern[at]
      const escape = name === undefined ? undefined : CLASS_ESCAPES[name]
      if (escape) { at += 1; return { test: escape } }
      if (name === 'b') throw new Refused('the escape \\b inside a class is not supported')
      return { code: escapedLiteral() }
    }
    while (peek() !== ']') {
      const from = single()
      if (peek() === '-' && pattern[at + 1] !== undefined && pattern[at + 1] !== ']') {
        at += 1
        const to = single()
        if (!('code' in from) || !('code' in to)) throw new Refused('a range in a class must be between two characters')
        if (from.code > to.code) throw new Refused('a range in a class is out of order')
        parts.push((c) => c >= from.code && c <= to.code)
      } else parts.push('code' in from ? literal(from.code) : from.test)
    }
    at += 1
    const any: CharTest = (c) => parts.some((part) => part(c))
    return negated ? not(any) : any
  }
  const quantifier = (): { min: number; max: number } | null => {
    const ch = peek()
    let bounds: { min: number; max: number } | null = null
    if (ch === '*') bounds = { min: 0, max: Infinity }
    else if (ch === '+') bounds = { min: 1, max: Infinity }
    else if (ch === '?') bounds = { min: 0, max: 1 }
    else if (ch === '{') {
      const found = /^\{(\d{1,5})(,(\d{0,5}))?\}/.exec(pattern.slice(at))
      if (!found) throw new Refused('a { must be a repetition such as {2,5}, or escaped as \\{')
      const min = Number(found[1])
      const max = found[2] === undefined ? min : found[3] === '' ? Infinity : Number(found[3])
      if (max < min) throw new Refused('a repetition is out of order')
      if (min > MAX_REPEAT || (max !== Infinity && max > MAX_REPEAT)) throw new Refused(`a repetition may be at most ${MAX_REPEAT}`)
      at += found[0].length - 1
      bounds = { min, max }
    }
    if (!bounds) return null
    at += 1
    // Lazy or greedy makes no difference to whether there is a match.
    if (peek() === '?') at += 1
    if (peek() !== undefined && '*+?{'.includes(peek()!)) throw new Refused('a quantifier cannot follow another quantifier')
    return bounds
  }
  const group = (): Term => {
    // At the character after (.
    if (pattern.startsWith('?=', at) || pattern.startsWith('?!', at)) throw new Refused('lookahead is not allowed')
    if (pattern.startsWith('?<=', at) || pattern.startsWith('?<!', at)) throw new Refused('lookbehind is not allowed')
    if (pattern.startsWith('?<', at)) throw new Refused('named groups are not allowed')
    if (pattern.startsWith('?:', at)) at += 2
    else if (peek() === '?') throw new Refused('this kind of group is not supported')
    const options: CharTest[][] = [[]]
    for (;;) {
      const ch = pattern[at]
      if (ch === undefined) throw new Refused('a group is not closed')
      at += 1
      if (ch === ')') break
      if (ch === '|') { options.push([]); continue }
      if (ch === '(') throw new Refused('groups cannot be nested')
      if (ch === '\\') {
        if (pattern[at] !== undefined && /[dDwWsSbB]/.test(pattern[at]!)) throw new Refused('a group may hold only alternatives of plain text, not classes or assertions')
        options[options.length - 1]!.push(literal(escapedLiteral()))
        continue
      }
      if (SPECIAL.has(ch)) throw new Refused(`a group may hold only alternatives of plain text, not ${ch}`)
      options[options.length - 1]!.push(literal(ch.charCodeAt(0)))
    }
    if (options.length > MAX_BRANCHES) throw new Refused(`a group may have at most ${MAX_BRANCHES} alternatives`)
    const bounds = quantifier()
    if (bounds && !(bounds.min === 0 && bounds.max === 1)) throw new Refused('a quantifier other than ? cannot apply to a group')
    return { kind: 'group', options, optional: bounds !== null }
  }

  const branches: Term[][] = [[]]
  while (at < pattern.length) {
    const ch = pattern[at]!
    at += 1
    const terms = branches[branches.length - 1]!
    if (ch === '|') {
      branches.push([])
      if (branches.length > MAX_BRANCHES) throw new Refused(`a pattern may have at most ${MAX_BRANCHES} alternatives`)
      continue
    }
    if (ch === '^' || ch === '$' || (ch === '\\' && (peek() === 'b' || peek() === 'B'))) {
      let test: Assertion
      if (ch === '^') test = (_text, index) => index === 0
      else if (ch === '$') test = (text, index) => index === text.length
      else {
        const negated = peek() === 'B'
        at += 1
        test = negated ? (text, index) => !boundary(text, index) : boundary
      }
      if (peek() !== undefined && '*+?{'.includes(peek()!)) throw new Refused('a quantifier cannot apply to an anchor or \\b')
      terms.push({ kind: 'assert', test })
      continue
    }
    if (ch === '(') { terms.push(group()); continue }
    let test: CharTest
    if (ch === '.') test = not(isLineEnd)
    else if (ch === '[') test = classAtom()
    else if (ch === '\\') {
      const escape = peek() === undefined ? undefined : CLASS_ESCAPES[peek()!]
      if (escape) { at += 1; test = escape }
      else test = literal(escapedLiteral())
    } else if (ch === ')') throw new Refused('a ) has no ( before it')
    else if (ch === ']' || ch === '}') throw new Refused(`escape a literal ${ch} as \\${ch}`)
    else if ('*+?{'.includes(ch)) throw new Refused(`${ch} has nothing to repeat`)
    else test = literal(ch.charCodeAt(0))
    const bounds = quantifier() ?? { min: 1, max: 1 }
    terms.push({ kind: 'atom', test, ...bounds })
  }
  for (const terms of branches) {
    // One that needs no character would be asked about every message.
    const consumes = terms.some((term) => (term.kind === 'atom' && term.min > 0) || (term.kind === 'group' && !term.optional && term.options.every((option) => option.length > 0)))
    if (!consumes) throw new Refused(branches.length > 1 ? 'an alternative matches without any text, so every message would match' : 'the pattern matches without any text, so every message would match')
  }
  return branches
}

function compile(branches: Term[][]): PromptPattern {
  const nodes: Node[] = [{ kind: 'match' }]
  const add = (node: Node): number => {
    nodes.push(node)
    if (nodes.length > MAX_STATES) throw new Refused(`the pattern is too large once its repetitions are written out (at most ${MAX_STATES} states)`)
    return nodes.length - 1
  }
  const chain = (tests: readonly CharTest[], next: number) => tests.reduceRight((after, test) => add({ kind: 'char', test, next: after }), next)
  // Built from the end, each term pointing at what follows it.
  const starts = branches.map((terms) => terms.reduceRight((next, term) => {
    if (term.kind === 'assert') return add({ kind: 'assert', test: term.test, next })
    if (term.kind === 'group') {
      const entry = term.options.map((option) => chain(option, next)).reduceRight((rest, option) => add({ kind: 'split', a: option, b: rest }))
      return term.optional ? add({ kind: 'split', a: entry, b: next }) : entry
    }
    let after = next
    if (term.max === Infinity) {
      // A loop: the split goes on to the character, which comes back to it.
      const loop = add({ kind: 'split', a: -1, b: next })
      const char = add({ kind: 'char', test: term.test, next: loop })
      nodes[loop] = { kind: 'split', a: char, b: next }
      after = loop
    } else {
      for (let optional = term.max - term.min; optional > 0; optional--) after = add({ kind: 'split', a: add({ kind: 'char', test: term.test, next: after }), b: after })
    }
    for (let required = term.min; required > 0; required--) after = add({ kind: 'char', test: term.test, next: after })
    return after
  }, 0))
  const start = starts.reduceRight((rest, branch) => add({ kind: 'split', a: branch, b: rest }))
  return { nodes, start }
}

// Null when the pattern is in the subset, else what in it is not, to show the plugin's author.
export function promptPatternProblem(pattern: string): string | null {
  if (pattern.length === 0) return 'the pattern is empty'
  if (pattern.length > PROMPT_PATTERN_MAX_LENGTH) return `the pattern is longer than ${PROMPT_PATTERN_MAX_LENGTH} characters`
  try {
    compile(parse(pattern))
    return null
  } catch (error) {
    if (error instanceof Refused) return error.message
    throw error
  }
}

// A pattern promptPatternProblem passed; throws on any other.
export function compilePromptPattern(pattern: string): PromptPattern {
  const problem = promptPatternProblem(pattern)
  if (problem) throw new Error(problem)
  return compile(parse(pattern))
}

// Whether the pattern matches anywhere in text: every state advances together, one character at a
// time, so the work is the text's length times the states at most, whatever the pattern.
export function promptPatternMatches(program: PromptPattern, text: string): boolean {
  const { nodes, start } = program
  const seen = new Uint32Array(nodes.length)
  let generation = 0
  let matched = false
  const stack: number[] = []
  const enter = (list: number[], from: number, at: number) => {
    stack.push(from)
    while (stack.length > 0) {
      const index = stack.pop()!
      if (seen[index] === generation) continue
      seen[index] = generation
      const node = nodes[index]!
      if (node.kind === 'match') matched = true
      else if (node.kind === 'char') list.push(index)
      else if (node.kind === 'split') stack.push(node.b, node.a)
      else if (node.test(text, at)) stack.push(node.next)
    }
  }
  generation += 1
  let current: number[] = []
  enter(current, start, 0)
  for (let at = 0; at < text.length && !matched; at++) {
    generation += 1
    const next: number[] = []
    const code = text.charCodeAt(at)
    for (const index of current) {
      const node = nodes[index]!
      if (node.kind === 'char' && node.test(code)) enter(next, node.next, at + 1)
    }
    // A search: a match may start at any character.
    enter(next, start, at + 1)
    current = next
  }
  return matched
}

// What a manifest's match compiles to, once per plugin list rather than per message.
export type PromptMatcher = { readonly keywords: readonly string[]; readonly pattern: PromptPattern | null }
export function promptMatcher(match: { keywords?: readonly string[]; pattern?: string }): PromptMatcher {
  return { keywords: (match.keywords ?? []).map((keyword) => keyword.toLowerCase()), pattern: match.pattern === undefined ? null : compilePromptPattern(match.pattern) }
}

// head: the start of the message (PROMPT_MATCH_CHARS); lower: the same lowercased, asked for only
// when a keyword needs it, so callers can make it once for every plugin.
export function promptMatches(matcher: PromptMatcher, head: string, lower: () => string): boolean {
  if (matcher.keywords.length > 0) {
    const text = lower()
    if (matcher.keywords.some((keyword) => text.includes(keyword))) return true
  }
  return matcher.pattern !== null && promptPatternMatches(matcher.pattern, head)
}
