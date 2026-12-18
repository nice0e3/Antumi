import { describe, expect, it } from 'vitest'
import { AgentProfile, Squad } from '@antumi/protocol'
import { matchesListSearch, narrowList, searchNeedle } from './list-search'

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`

const profile = (n: number, name: string, description: string, archivedAt: number | null, updatedAt: number): AgentProfile => AgentProfile.parse({
  id: id(n), name, description, agent: 'claude', archivedAt, createdAt: 0, updatedAt
})

const squad = (n: number, name: string, description: string, archivedAt: number | null, updatedAt: number): Squad => Squad.parse({
  id: id(n), name, description, archivedAt, createdAt: 0, updatedAt, leaderId: id(n * 10 + 1),
  members: [
    { id: id(n * 10 + 1), name: `${name} lead`, agent: 'claude', capability: 'readOnly' },
    { id: id(n * 10 + 2), name: `${name} dev`, agent: 'codex', capability: 'develop' }
  ]
})

// Newest first, as both pages order them; archivedAt numbers are deliberately 0 to prove that
// "archived" is checked by null, not truthiness.
const profiles = [
  profile(1, 'Reviewer', 'Checks API changes', null, 50),
  profile(2, '文档助手', '整理发布说明', null, 40),
  profile(3, '审查归档', '历史 REVIEW 记录', 0, 30),
  profile(4, 'Release', 'Deploys builds', 0, 20),
  profile(5, 'Writer', 'Writes guides', null, 10)
]
const squads = [
  squad(11, 'Review team', 'Code review and acceptance', null, 50),
  squad(12, '支付团队', '结算与对账', null, 40),
  squad(13, '归档审查', 'Old REVIEW notes', 0, 30),
  squad(14, 'Shipping', 'Deploys builds', 0, 20)
]

describe('agent list search', () => {
  it('matches the name in either tab, ignoring case', () => {
    expect(narrowList(profiles, 'active', 'review').map((item) => item.name)).toEqual(['Reviewer'])
    expect(narrowList(profiles, 'active', 'REVIEWER').map((item) => item.name)).toEqual(['Reviewer'])
    expect(narrowList(profiles, 'archived', '审查').map((item) => item.name)).toEqual(['审查归档'])
    expect(narrowList(squads, 'active', '支付').map((item) => item.name)).toEqual(['支付团队'])
    expect(narrowList(squads, 'archived', 'shipping').map((item) => item.name)).toEqual(['Shipping'])
  })

  it('matches the description in either tab, ignoring case', () => {
    expect(narrowList(profiles, 'active', 'api').map((item) => item.name)).toEqual(['Reviewer'])
    expect(narrowList(profiles, 'archived', 'review').map((item) => item.name)).toEqual(['审查归档'])
    expect(narrowList(squads, 'active', 'acceptance').map((item) => item.name)).toEqual(['Review team'])
    expect(narrowList(squads, 'archived', 'DEPLOYS').map((item) => item.name)).toEqual(['Shipping'])
  })

  it('combines the search with the active or archived tab', () => {
    // "review" names an active profile and describes an archived one.
    expect(narrowList(profiles, 'active', 'review').map((item) => item.name)).toEqual(['Reviewer'])
    expect(narrowList(profiles, 'archived', 'review').map((item) => item.name)).toEqual(['审查归档'])
    // Same for teams: the active name and the archived description.
    expect(narrowList(squads, 'active', 'review').map((item) => item.name)).toEqual(['Review team'])
    expect(narrowList(squads, 'archived', 'review').map((item) => item.name)).toEqual(['归档审查'])
  })

  it('trims the keyword and treats blank as no search', () => {
    expect(searchNeedle('  Reviewer  ')).toBe('reviewer')
    expect(searchNeedle('   ')).toBe('')
    expect(matchesListSearch(profiles[0]!, '  api  ')).toBe(true)
    expect(narrowList(profiles, 'active', '  reviewer  ').map((item) => item.name)).toEqual(['Reviewer'])
    expect(narrowList(profiles, 'active', '   ').map((item) => item.name)).toEqual(['Reviewer', '文档助手', 'Writer'])
    expect(narrowList(profiles, 'archived', '').map((item) => item.name)).toEqual(['审查归档', 'Release'])
    expect(narrowList(squads, 'active', '\t').map((item) => item.name)).toEqual(['Review team', '支付团队'])
  })

  it('returns nothing when no card matches', () => {
    expect(narrowList(profiles, 'active', 'missing')).toEqual([])
    expect(narrowList(profiles, 'archived', 'missing')).toEqual([])
    expect(narrowList(squads, 'active', 'missing')).toEqual([])
    expect(narrowList(squads, 'archived', 'missing')).toEqual([])
  })

  it('keeps the order the page sorted the cards in', () => {
    expect(narrowList(profiles, 'active', 'e').map((item) => item.name)).toEqual(['Reviewer', 'Writer'])
    expect(narrowList(squads, 'archived', 'e').map((item) => item.name)).toEqual(['归档审查', 'Shipping'])
  })
})
