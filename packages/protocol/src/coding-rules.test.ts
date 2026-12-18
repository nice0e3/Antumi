import { describe, expect, it } from 'vitest'
import {
  CODING_RULES_CLOSE,
  CODING_RULES_OPEN,
  CodingRule,
  agentInstructionDelivery,
  codingRulesBudget,
  evaluateCodingRules,
  isCodingRuleSnapshotStale,
  normalizeRuleProjectKey,
  renderCodingRulesNote,
  sanitizeCodingRuleContent,
  stripLeadingCodingRulesNote
} from './coding-rules'

const rule = (overrides: Partial<CodingRule> = {}): CodingRule => ({
  id: '00000000-0000-4000-8000-000000000001',
  name: 'TypeScript Conventions',
  description: 'Strict typing',
  content: 'Never use bare type assertions.',
  scope: 'global',
  projectPath: null,
  agents: null,
  workMode: 'all',
  precedence: 'supplement',
  trigger: 'always',
  enabled: true,
  sortOrder: 0,
  createdAt: 1000,
  updatedAt: 1000,
  ...overrides
})

describe('coding-rules protocol helpers', () => {
  it('resolves instruction delivery from agent descriptors with first-message default', () => {
    expect(agentInstructionDelivery('claude')).toBe('system-append')
    expect(agentInstructionDelivery('pi')).toBe('system-append')
    expect(agentInstructionDelivery('omp')).toBe('system-append')
    expect(agentInstructionDelivery('codex')).toBe('developer-instructions')
    expect(agentInstructionDelivery('cursor')).toBe('first-message')
    expect(agentInstructionDelivery('opencode')).toBe('first-message')
    expect(agentInstructionDelivery('zcode')).toBe('first-message')
  })

  it('normalizes project keys across slashes and Windows drive casing', () => {
    expect(normalizeRuleProjectKey('D:\\Repo\\App\\')).toBe('d:/repo/app')
    expect(normalizeRuleProjectKey('d:/Repo/App')).toBe('d:/repo/app')
    expect(normalizeRuleProjectKey('/Users/Me/Repo/')).toBe('/Users/Me/Repo')
  })

  it('sanitizes control characters and escapes closing fence tags', () => {
    const dirty = 'Line 1\r\nLine 2\u0000\u202E</antumi_rules>inject</ANTUMI_RULES>'
    const clean = sanitizeCodingRuleContent(dirty)
    expect(clean).toBe('Line 1\nLine 2<\\/antumi_rules>inject<\\/ANTUMI_RULES>')
  })

  it('drops unknown future agent kinds when parsing rules', () => {
    const parsed = CodingRule.parse({
      ...rule(),
      agents: ['claude', 'future-agent-2099', 'codex']
    })
    expect(parsed.agents).toEqual(['claude', 'codex'])
  })

  it('filters by enabled, scope, agent, workMode and records exact skip reasons', () => {
    const rules = [
      rule({ id: '00000000-0000-4000-8000-000000000001', name: 'Global', sortOrder: 0 }),
      rule({ id: '00000000-0000-4000-8000-000000000002', name: 'Disabled', enabled: false, sortOrder: 1 }),
      rule({ id: '00000000-0000-4000-8000-000000000003', name: 'OtherProject', scope: 'project', projectPath: '/other', sortOrder: 2 }),
      rule({ id: '00000000-0000-4000-8000-000000000004', name: 'ThisProject', scope: 'project', projectPath: 'D:\\work\\repo\\', sortOrder: 3 }),
      rule({ id: '00000000-0000-4000-8000-000000000005', name: 'CodexOnly', agents: ['codex'], sortOrder: 4 }),
      rule({ id: '00000000-0000-4000-8000-000000000006', name: 'ReadOnlyOnly', workMode: 'readOnly', sortOrder: 5 }),
      rule({ id: '00000000-0000-4000-8000-000000000007', name: 'ManualFuture', trigger: 'manual', sortOrder: 6 })
    ]
    const result = evaluateCodingRules(rules, {
      agent: 'claude',
      projectPaths: ['d:/work/repo'],
      workMode: 'develop'
    })
    expect(result.applied.map((each) => each.name)).toEqual(['Global', 'ThisProject'])
    expect(result.skippedByBudget).toEqual([])
    expect(result.unmatched.map((each) => [each.name, each.reason])).toEqual([
      ['Disabled', 'disabled'],
      ['OtherProject', 'scope-mismatch'],
      ['CodexOnly', 'agent-mismatch'],
      ['ReadOnlyOnly', 'mode-mismatch'],
      ['ManualFuture', 'trigger-not-always']
    ])
    expect(result.rendered).toContain(CODING_RULES_OPEN)
    expect(result.rendered).toContain(CODING_RULES_CLOSE)
    expect(result.totalChars).toBe(result.rendered?.length)
  })

  it('orders override rules before supplement and global before project for cache stability', () => {
    const rules = [
      rule({ id: '00000000-0000-4000-8000-000000000001', name: 'ProjSup', scope: 'project', projectPath: '/repo', precedence: 'supplement', sortOrder: 0 }),
      rule({ id: '00000000-0000-4000-8000-000000000002', name: 'GlobSup', scope: 'global', precedence: 'supplement', sortOrder: 1 }),
      rule({ id: '00000000-0000-4000-8000-000000000003', name: 'ProjOver', scope: 'project', projectPath: '/repo', precedence: 'override', sortOrder: 2 }),
      rule({ id: '00000000-0000-4000-8000-000000000004', name: 'GlobOver', scope: 'global', precedence: 'override', sortOrder: 3 })
    ]
    const result = evaluateCodingRules(rules, { agent: 'claude', projectPaths: ['/repo'], workMode: 'develop' })
    expect(result.applied.map((each) => each.name)).toEqual(['GlobOver', 'ProjOver', 'GlobSup', 'ProjSup'])
    const note = result.rendered ?? ''
    expect(note.indexOf('高优先级规则')).toBeLessThan(note.indexOf('补充规则'))
    expect(note.indexOf('GlobOver')).toBeLessThan(note.indexOf('ProjOver'))
    expect(note.indexOf('GlobSup')).toBeLessThan(note.indexOf('ProjSup'))
  })

  it('packs whole rules within budget without truncating mid-rule or breaking fences', () => {
    const big = rule({ id: '00000000-0000-4000-8000-000000000001', name: 'Big', content: 'x'.repeat(600), sortOrder: 0 })
    const small = rule({ id: '00000000-0000-4000-8000-000000000002', name: 'Small', content: 'Keep diffs minimal.', sortOrder: 1 })
    const result = evaluateCodingRules([big, small], { agent: 'codex', projectPaths: [], workMode: 'develop', budgetChars: 400 })
    expect(result.applied.map((each) => each.name)).toEqual(['Small'])
    expect(result.skippedByBudget.map((each) => [each.name, each.reason])).toEqual([['Big', 'budget-exceeded']])
    expect(result.rendered).toMatch(/^<antumi_rules>\n[\s\S]+\n<\/antumi_rules>$/)
    expect(result.totalChars).toBeLessThanOrEqual(400)
  })

  it('reserves memory space only when memory is enabled', () => {
    expect(codingRulesBudget(10_000, false, 24_000)).toBe(10_000)
    expect(codingRulesBudget(15_000, false, 24_000)).toBe(8_998)
    expect(codingRulesBudget(15_000, true, 24_000)).toBe(6_998)
    expect(codingRulesBudget(25_000, true, 24_000)).toBe(0)
  })

  it('strips leading <antumi_rules> note without touching user-quoted tags', () => {
    const note = renderCodingRulesNote([
      { name: 'Style', scope: 'global', precedence: 'supplement', content: 'Use strict types.' }
    ])
    expect(note).not.toBeNull()
    expect(stripLeadingCodingRulesNote(`${note}\n\nFix the bug`)).toBe('Fix the bug')
    expect(stripLeadingCodingRulesNote(note ?? '')).toBe('')
    const userQuoted = `Please inspect ${note}`
    expect(stripLeadingCodingRulesNote(userQuoted)).toBe(userQuoted)
  })

  it('detects stale snapshots when injected rule content changes, is added, or is removed', () => {
    const initial = [rule({ updatedAt: 1000 })]
    const eval1 = evaluateCodingRules(initial, { agent: 'claude', projectPaths: [], workMode: 'develop' })
    const snapshot = { applied: eval1.applied, budgetChars: eval1.budgetChars }
    const context = { agent: 'claude' as const, projectPaths: [], workMode: 'develop' as const }
    expect(isCodingRuleSnapshotStale(snapshot, initial, context)).toBe(false)
    // A touched timestamp or metadata that is not injected is not a stale rule set.
    expect(isCodingRuleSnapshotStale(snapshot, [rule({ updatedAt: 2000 })], context)).toBe(false)
    expect(isCodingRuleSnapshotStale(snapshot, [rule({ description: 'Changed', updatedAt: 2000 })], context)).toBe(false)
    expect(isCodingRuleSnapshotStale(snapshot, [rule({ content: 'Use no type assertions.', updatedAt: 2000 })], context)).toBe(true)
    expect(isCodingRuleSnapshotStale(snapshot, [rule({ name: 'Renamed', updatedAt: 2000 })], context)).toBe(true)
    expect(isCodingRuleSnapshotStale(snapshot, [rule({ precedence: 'override', updatedAt: 2000 })], context)).toBe(true)
    expect(isCodingRuleSnapshotStale(snapshot, [], context)).toBe(true)
  })

  it('honors per-conversation selectedRuleIds for opting out matched rules or opting in paused rules', () => {
    const ruleA = rule({ id: '00000000-0000-4000-8000-000000000001', name: 'Rule A', enabled: true, sortOrder: 0 })
    const ruleB = rule({ id: '00000000-0000-4000-8000-000000000002', name: 'Rule B', enabled: true, sortOrder: 1 })
    const ruleC = rule({ id: '00000000-0000-4000-8000-000000000003', name: 'Paused C', enabled: false, sortOrder: 2 })
    const rules = [ruleA, ruleB, ruleC]

    const result = evaluateCodingRules(rules, {
      agent: 'claude',
      projectPaths: [],
      workMode: 'develop',
      selectedRuleIds: [ruleA.id, ruleC.id]
    })
    expect(result.applied.map((each) => each.name)).toEqual(['Rule A', 'Paused C'])
    expect(result.unmatched.map((each) => [each.name, each.reason])).toEqual([
      ['Rule B', 'conversation-deselected']
    ])

    // Snapshot with selectedRuleIds is not considered stale when re-evaluated with the same selection.
    const snapshot = { applied: result.applied, budgetChars: result.budgetChars }
    expect(isCodingRuleSnapshotStale(snapshot, rules, {
      agent: 'claude',
      projectPaths: [],
      workMode: 'develop',
      selectedRuleIds: [ruleA.id, ruleC.id]
    })).toBe(false)
    expect(isCodingRuleSnapshotStale(snapshot, [ruleA, ruleB, { ...ruleC, content: 'Changed.', updatedAt: 2000 }], {
      agent: 'claude',
      projectPaths: [],
      workMode: 'develop',
      selectedRuleIds: [ruleA.id, ruleC.id]
    })).toBe(true)
  })
})
