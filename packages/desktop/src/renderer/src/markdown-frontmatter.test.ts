import { describe, expect, it } from 'vitest'
import { extractFrontmatter, splitFrontmatter } from './markdown-frontmatter'

describe('extractFrontmatter', () => {
  it('extracts YAML mappings with primitives, lists, empty arrays, and nested objects', () => {
    const doc = [
      '---',
      'name: antumi-skill',
      'version: 2',
      'enabled: true',
      'tags:',
      '  - markdown',
      '  - preview',
      'empty: []',
      'meta:',
      '  author: Neverthink-hhf',
      '---',
      '',
      '# Title'
    ].join('\n')
    const result = extractFrontmatter(doc)
    expect(result.body).toBe('\n# Title')
    expect(result.entries).toEqual([
      { key: 'name', value: { kind: 'text', text: 'antumi-skill' } },
      { key: 'version', value: { kind: 'text', text: '2' } },
      { key: 'enabled', value: { kind: 'text', text: 'true' } },
      { key: 'tags', value: { kind: 'list', items: ['markdown', 'preview'] } },
      { key: 'empty', value: { kind: 'text', text: '[]' } },
      { key: 'meta', value: { kind: 'text', text: 'author: Neverthink-hhf' } }
    ])
  })

  it('handles UTF-8 BOM, CRLF endings, ... closing fence, and indented --- inside block scalars', () => {
    const crlf = '\uFEFF---\r\ntitle: Guide\r\ndescription: |\r\n  line 1\r\n  ---\r\n  line 2\r\n...\r\nBody'
    const result = extractFrontmatter(crlf)
    expect(result.entries).toEqual([
      { key: 'title', value: { kind: 'text', text: 'Guide' } },
      { key: 'description', value: { kind: 'text', text: 'line 1\n---\nline 2' } }
    ])
    expect(result.body).toBe('Body')
  })

  it('handles frontmatter-only documents with no trailing newline', () => {
    const result = extractFrontmatter('---\nname: solo\n---')
    expect(result.entries).toEqual([{ key: 'name', value: { kind: 'text', text: 'solo' } }])
    expect(result.body).toBe('')
  })

  it('guards the 16 KiB scan boundary against truncated pseudo-fences while accepting exact-fit headers', () => {
    const prefix = '---\nbody: '
    // Place "\n---" ending at exactly index 16384, followed by "-" or "foo" so the real line is not a closing fence.
    const pad = 'a'.repeat(16384 - prefix.length - 4)
    const fourDashes = `${prefix}${pad}\n----\nrest`
    const trailingWord = `${prefix}${pad}\n---foo\nrest`
    expect(fourDashes.slice(16380, 16384)).toBe('\n---')
    expect(extractFrontmatter(fourDashes)).toEqual({ entries: [], body: fourDashes })
    expect(extractFrontmatter(trailingWord)).toEqual({ entries: [], body: trailingWord })

    const exactPad = 'b'.repeat(16384 - prefix.length - 5)
    const exactFit = `${prefix}${exactPad}\n---\n# After`
    expect(exactFit.indexOf('\n---\n') + 5).toBe(16384)
    const parsed = extractFrontmatter(exactFit)
    expect(parsed.entries).toEqual([{ key: 'body', value: { kind: 'text', text: exactPad } }])
    expect(parsed.body).toBe('# After')
  })

  it('handles special YAML types, non-string/empty keys, cycles, alias bombs, and prototype keys safely', () => {
    const bomb = [
      '---',
      'a: &a [x, x, x, x]',
      'b: &b [*a, *a, *a, *a]',
      'c: &c [*b, *b, *b, *b]',
      'd: &d [*c, *c, *c, *c]',
      '---',
      '# Body'
    ].join('\n')
    expect(extractFrontmatter(bomb)).toEqual({ entries: [], body: bomb })

    const cyclicObj = extractFrontmatter('---\na: &a\n  self: *a\n---\nBody')
    expect(cyclicObj.entries).toHaveLength(1)
    expect(cyclicObj.entries[0]?.key).toBe('a')
    expect(cyclicObj.body).toBe('Body')

    const cyclicArr = extractFrontmatter('---\na: &a\n  - *a\n---\nBody')
    expect(cyclicArr.entries).toHaveLength(1)
    expect(cyclicArr.entries[0]?.key).toBe('a')

    const proto = extractFrontmatter('---\n__proto__:\n  polluted: true\nconstructor: safe\ntoString: value\n---\nBody')
    expect(Object.prototype).not.toHaveProperty('polluted')
    expect(proto.entries.map((entry) => entry.key)).toContain('constructor')
    expect(proto.entries.map((entry) => entry.key)).toContain('toString')

    const binary = '---\n!!binary R0lGODlh\n---\n# Heading'
    const yamlSet = '---\n!!set\n  ? a\n  ? b\n---\n# Heading'
    const commentOnly = '---\n# just a comment\n---\n# Heading'
    for (const sample of [binary, yamlSet, commentOnly]) {
      expect(extractFrontmatter(sample)).toEqual({ entries: [], body: sample })
    }

    const exotic = extractFrontmatter([
      '---',
      '1: one',
      'true: yes',
      'null: dropped-empty-key',
      '"   ": dropped-blank-key',
      '[a, b]: collection-key',
      'emptyVal: null',
      'mixedList: [a, null, b]',
      'blankList: [null, ""]',
      'created: !!timestamp 2026-01-01',
      '---',
      'Body'
    ].join('\n'))
    expect(exotic.entries.map((entry) => entry.key)).not.toContain('')
    expect(exotic.entries.map((entry) => entry.key)).not.toContain('   ')
    expect(exotic.entries).toEqual(expect.arrayContaining([
      { key: '1', value: { kind: 'text', text: 'one' } },
      { key: 'true', value: { kind: 'text', text: 'yes' } },
      { key: 'emptyVal', value: { kind: 'text', text: '' } },
      { key: 'mixedList', value: { kind: 'text', text: '- a\n- null\n- b' } },
      { key: 'blankList', value: { kind: 'text', text: '- null\n- ""' } }
    ]))
    expect(exotic.entries.find((entry) => entry.key === 'created')?.value).toEqual({ kind: 'text', text: '2026-01-01T00:00:00.000Z' })

    const unindentedFence = extractFrontmatter('---\ndescription: |\n  first\n---\nsecond\n---\nBody')
    expect(unindentedFence.entries).toEqual([{ key: 'description', value: { kind: 'text', text: 'first' } }])
    expect(unindentedFence.body).toBe('second\n---\nBody')
  })

  it('reads unquoted values that strict YAML rejects, as Claude Code writes them', () => {
    const doc = '---\nname: reviewer\ndescription: Use this agent when: reviewing. Examples: <example>Context: a diff</example>\n---\n# Body'
    const result = extractFrontmatter(doc)
    expect(result.body).toBe('# Body')
    expect(result.entries).toEqual([
      { key: 'name', value: { kind: 'text', text: 'reviewer' } },
      { key: 'description', value: { kind: 'text', text: 'Use this agent when: reviewing. Examples: <example>Context: a diff</example>' } }
    ])
  })

  it('leaves leading horizontal rules, setext headings, empty blocks, invalid YAML, and oversized headers untouched', () => {
    const hr = '---\n\nkey: value\n---\n'
    const setext = '---\nHeading\n---\n'
    const empty = '---\n---\n# Heading'
    const invalid = '---\nname: [unclosed\n---\n# Heading'
    const array = '---\n- one\n- two\n---\n# Heading'
    const huge = `---\nbody: ${'x'.repeat(20000)}\n---\n# Heading`
    for (const sample of [hr, setext, empty, invalid, array, huge]) {
      expect(extractFrontmatter(sample)).toEqual({ entries: [], body: sample })
    }
  })
})

describe('splitFrontmatter', () => {
  it('lowercases keys, reads lenient values and CRLF, and keeps the body', () => {
    const result = splitFrontmatter('---\r\nName: reviewer\r\ndescription: Use when: reviewing\r\nname: last\r\n---\r\nBody')
    expect({ ...result.fields }).toEqual({ name: 'last', description: 'Use when: reviewing' })
    expect(result).toMatchObject({ body: 'Body', emptyFence: false })
  })

  it('separates the body after an empty fence and leaves other text whole', () => {
    expect(splitFrontmatter('---\n\n---\nBody')).toMatchObject({ body: 'Body', emptyFence: true })
    for (const text of ['Body', '---\nno closing', '---\n- one\n---\nBody', '---\nname: [unclosed\n---\nBody']) {
      expect(splitFrontmatter(text)).toMatchObject({ body: text, emptyFence: false })
    }
  })
})
