import { describe, expect, it } from 'vitest'
import {
  MAX_ALWAYS_RULE_CHARS,
  RECOMMENDED_ALWAYS_RULE_CHARS,
  type CodingRule,
  type ConversationRuleSnapshots,
  type ConversationStage,
  type StageRuleSnapshot
} from '@antumi/protocol'
import {
  rulesBudgetStatus,
  stageSnapshotForDivider,
  summarizeConversationRules
} from './coding-rules-presentation'

const makeRule = (overrides: Partial<CodingRule> = {}): CodingRule => ({
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Strict TypeScript',
  description: '',
  content: 'Avoid bare type assertions.',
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

const makeStageSnapshot = (overrides: Partial<StageRuleSnapshot> = {}): StageRuleSnapshot => ({
  conversationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  stageId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  agent: 'claude',
  delivery: 'system-append',
  builtAt: 1000,
  totalChars: 120,
  budgetChars: 10000,
  applied: [
    {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Strict TypeScript',
      scope: 'global',
      projectPath: null,
      precedence: 'supplement',
      trigger: 'always',
      deliveryStatus: 'injected',
      ruleUpdatedAt: 1000,
      chars: 26,
      content: 'Avoid bare type assertions.'
    }
  ],
  skippedByBudget: [],
  unmatched: [],
  stale: false,
  ...overrides
})

const makeStage = (overrides: Partial<ConversationStage> = {}): ConversationStage => ({
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  conversationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  agent: 'claude',
  providerSessionId: null,
  sessionId: null,
  receivedSequence: 0,
  startedAt: 1000,
  endedAt: null,
  exitCode: null,
  ...overrides
})

describe('coding-rules-presentation', () => {
  it('classifies enabled always-on rule budget levels cleanly', () => {
    expect(rulesBudgetStatus([
      makeRule({ enabled: false, content: 'x'.repeat(MAX_ALWAYS_RULE_CHARS) }),
      makeRule({ trigger: 'manual', content: 'x'.repeat(MAX_ALWAYS_RULE_CHARS) }),
      makeRule({ content: 'short' })
    ])).toEqual({ enabledCount: 1, totalChars: 5, level: 'ok' })

    expect(rulesBudgetStatus([
      makeRule({ content: 'x'.repeat(RECOMMENDED_ALWAYS_RULE_CHARS + 1) })
    ]).level).toBe('recommended')

    expect(rulesBudgetStatus([
      makeRule({ content: 'x'.repeat(MAX_ALWAYS_RULE_CHARS + 1) })
    ]).level).toBe('exceeded')
  })

  it('summarizes header chip states for disabled, applied, warning, stale, and empty conversations', () => {
    expect(summarizeConversationRules(null, false).visible).toBe(false)
    expect(summarizeConversationRules(null, true)).toMatchObject({ visible: true, kind: 'disabled' })

    const appliedSnapshots: ConversationRuleSnapshots = {
      stages: [makeStageSnapshot({ stale: true })],
      nativeFiles: []
    }
    expect(summarizeConversationRules(appliedSnapshots, false)).toMatchObject({
      visible: true,
      kind: 'applied',
      appliedCount: 1,
      skippedCount: 0,
      stale: true,
      delivery: 'system-append'
    })

    const warningSnapshots: ConversationRuleSnapshots = {
      stages: [makeStageSnapshot({
        skippedByBudget: [{
          id: '22222222-2222-4222-8222-222222222222',
          name: 'Long Rule',
          scope: 'global',
          projectPath: null,
          reason: 'budget-exceeded'
        }]
      })],
      nativeFiles: []
    }
    expect(summarizeConversationRules(warningSnapshots, false)).toMatchObject({
      visible: true,
      kind: 'warning',
      appliedCount: 1,
      skippedCount: 1
    })

    const nativeOnly: ConversationRuleSnapshots = {
      stages: [],
      nativeFiles: [{
        path: '/repo/AGENTS.md',
        displayPath: 'AGENTS.md',
        scope: 'project',
        kind: 'AGENTS.md',
        agents: [],
        bytes: 42
      }]
    }
    expect(summarizeConversationRules(nativeOnly, false)).toMatchObject({
      visible: true,
      kind: 'empty',
      nativeCount: 1
    })
  })

  it('maps restarted stage snapshots back to their visible timeline divider without crossing handoffs or redos', () => {
    const s1 = makeStage({ id: 'stage-1', agent: 'claude', startedAt: 1000 })
    const s2 = makeStage({ id: 'stage-2', agent: 'claude', startedAt: 2000 })
    const s3 = makeStage({ id: 'stage-3', agent: 'codex', startedAt: 3000 })

    // Stage 1 ran before coding rules were turned on; stage 2 restarted same agent with a snapshot.
    const snap2 = makeStageSnapshot({ stageId: 'stage-2', agent: 'claude' })
    const snap3 = makeStageSnapshot({ stageId: 'stage-3', agent: 'codex', delivery: 'developer-instructions' })
    expect(stageSnapshotForDivider('stage-1', [s1, s2, s3], [snap2, snap3])?.stageId).toBe('stage-2')
    expect(stageSnapshotForDivider('stage-3', [s1, s2, s3], [snap2, snap3])?.stageId).toBe('stage-3')

    // A redo between stage 1 and stage 2 breaks the contiguous restart run.
    expect(stageSnapshotForDivider('stage-1', [s1, s2], [snap2], [1500])).toBeNull()
  })
})
