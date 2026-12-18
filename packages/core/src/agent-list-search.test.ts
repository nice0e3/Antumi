import { describe, expect, it } from 'vitest'
import { COMPACT_ABOVE, pickSaved, searchAgents, shortDescription } from './agent-list-search'

const agent = (name: string, description = '') => ({ name, description })
const many = (count: number) => Array.from({ length: count }, (_, index) => agent(`agent ${index}`, `desc ${index}`))

describe('pickSaved', () => {
  it('keeps up to the threshold as it is', () => {
    const saved = many(COMPACT_ABOVE)
    expect(pickSaved(saved, undefined)).toEqual({ shown: saved, compact: false })
    expect(pickSaved(saved, '  ')).toEqual({ shown: saved, compact: false })
  })
  it('compacts above it with a note', () => {
    const picked = pickSaved(many(COMPACT_ABOVE + 1), undefined)
    expect(picked.compact).toBe(true)
    expect(picked.shown).toHaveLength(COMPACT_ABOVE + 1)
    expect(picked.note).toContain('21')
  })
  it('gives full matches for a query even among many', () => {
    const saved = [...many(30), agent('Reviewer', 'code review')]
    expect(pickSaved(saved, 'review')).toEqual({ shown: [agent('Reviewer', 'code review')], compact: false })
  })
  it('compacts a broad query that matches more than the threshold', () => {
    const picked = pickSaved(many(30), 'desc')
    expect(picked.compact).toBe(true)
    expect(picked.shown).toHaveLength(30)
    expect(picked.note).toContain('30')
  })
  it('says so when nothing matches', () => {
    const picked = pickSaved(many(3), 'zzz')
    expect(picked.shown).toEqual([])
    expect(picked.note).toContain('3')
  })
})

describe('searchAgents', () => {
  const saved = [agent('写作助手', '润色文章'), agent('代码审查', '审查代码质量和安全'), agent('Security Auditor', 'review code for security'), agent('Test Writer', 'write unit tests')]
  it('finds a Chinese query without spaces', () => {
    expect(searchAgents(saved, '审查').map((a) => a.name)).toEqual(['代码审查'])
    expect(searchAgents(saved, '代码审查').map((a) => a.name)).toEqual(['代码审查'])
  })
  it('matches any word, case-insensitively, ranked by hits then name', () => {
    expect(searchAgents(saved, 'SECURITY review code').map((a) => a.name)).toEqual(['Security Auditor'])
    expect(searchAgents(saved, 'tests security').map((a) => a.name)).toEqual(['Security Auditor', 'Test Writer'])
  })
  it('puts name hits before description hits', () => {
    const found = searchAgents([agent('Other', 'does docs'), agent('Docs', 'writes')], 'docs')
    expect(found.map((a) => a.name)).toEqual(['Docs', 'Other'])
  })
})

describe('shortDescription', () => {
  it('cuts long text with an ellipsis and leaves short text', () => {
    expect(shortDescription('短')).toBe('短')
    const cut = shortDescription('字'.repeat(200))
    expect([...cut]).toHaveLength(81)
    expect(cut.endsWith('…')).toBe(true)
  })
})
