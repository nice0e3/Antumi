import { describe, expect, it } from 'vitest'
import { AGENT_CALL_TOOLS, MANAGEMENT_TOOLS, PULL_REQUEST_TOOLS, SQUAD_TOOL_NAMES, agentDescriptor, antigravityProviderError, shouldShowTurnPerformance, type ChatItem } from '@antumi/protocol'
import { readableNotice, turnMetricValues, turnPerformanceText, turnRequestLines, turnText, usageLimitText, workedFor } from './chat-text'
import { fill, locale, strings } from './i18n'
import { runSummary, toolDetail, toolLabel } from './tool-labels'

// In whichever language the test machine runs: the words come from strings, the logic is checked.

describe('naming tool calls as the computer does', () => {
  it('names the agents’ own tools, Antumi’s and the browser’s', () => {
    expect(toolLabel('Bash')).toBe(strings.toolNames.command)
    expect(toolLabel('fileChange')).toBe(strings.toolNames.modifyFiles)
    expect(toolLabel(`mcp__antumi__${MANAGEMENT_TOOLS.profileList}`)).toBe(strings.antumiTools.profileList)
    expect(toolLabel(`mcp__antumi__${AGENT_CALL_TOOLS.dispatch}`)).toBe(strings.antumiTools.agentDispatch)
    expect(toolLabel(`mcp__antumi__${SQUAD_TOOL_NAMES.roster}`)).toBe(strings.antumiTools.squadRoster)
    expect(toolLabel(`mcp__antumi__${PULL_REQUEST_TOOLS.create}`)).toBe(strings.antumiTools.pullRequestCreate)
    expect(toolLabel('mcp__antumi__browser_navigate')).toBe(strings.browserTools.navigate)
  })

  it('names another MCP server’s tool by the server and the tool, and leaves an unknown one as it is', () => {
    expect(toolLabel('mcp__claude_ai_Linear_App__get_issue')).toBe('Linear App · get_issue')
    expect(toolLabel('mcp__x__y', { name: 'Get issue', server: 'Atlassian' })).toBe('Atlassian · Get issue')
    expect(toolLabel('somethingNew')).toBe('somethingNew')
  })

  it('sums a run up by what it did, in the order each kind came up', () => {
    const run = [{ name: 'Read' }, { name: 'Bash' }, { name: 'Read' }, { name: 'Grep' }, { name: 'TodoWrite' }]
    expect(runSummary(run)).toBe([
      fill(strings.runReadFiles, { count: 2 }), fill(strings.runCommands, { count: 1 }), fill(strings.runSearched, { count: 1 }),
      fill(strings.runTimes, { label: strings.toolNames.updateSteps, count: 1 })
    ].join(strings.listSeparator))
  })
})

const turn = (overrides: Partial<Extract<ChatItem, { kind: 'turn' }>>): Extract<ChatItem, { kind: 'turn' }> => ({
  kind: 'turn', id: 't', stageId: 's', revision: 0, at: 0, state: 'completed', error: null, durationMs: null, ...overrides
})

describe('the chat’s own lines', () => {
  it('says how long something worked', () => {
    expect(workedFor(4_200)).toBe(fill(strings.durationSeconds, { seconds: 4 }))
    expect(workedFor(65_000)).toBe(fill(strings.durationMinutesSeconds, { minutes: 1, seconds: 5 }))
    expect(workedFor(3_600_000)).toBe(fill(strings.durationHours, { hours: 1 }))
  })

  it('says how a turn ended, with its time and tokens', () => {
    const took = ` · ${fill(strings.durationSeconds, { seconds: 3 })} · ↑ 1.2k ↓ 340`
    expect(turnText(turn({ durationMs: 3000, usage: { input: 1200, output: 340 } }))).toBe(fill(strings.turnCompleted, { why: '', took }))
    expect(turnText(turn({ state: 'failed', error: 'boom', resumed: true, resumedBy: 'subagent' })))
      .toBe(fill(strings.turnFailed, { why: strings.resumedAfterSubagent, took: '', error: '：boom' }))
  })

  it('says when a usage limit lifts, or that it did', () => {
    const limit: Extract<ChatItem, { kind: 'usageLimit' }> = { kind: 'usageLimit', id: 'l', stageId: 's', revision: 0, at: 0, message: null, resetsAt: null, autoContinue: false, status: 'waiting', continueAt: null, continuedAt: null, error: null }
    expect(usageLimitText(limit)).toBe(strings.usageLimitExhausted)
    expect(usageLimitText({ ...limit, resetsAt: 1000 }, 2000)).toBe(strings.usageLimitRestored)
    expect(usageLimitText({ ...limit, status: 'continued' })).toBe(strings.usageLimitResumed)
  })

  it('reads Claude’s epoch reset time as a clock time', () => {
    expect(readableNotice('Claude AI usage limit reached|1700000000')).not.toContain('1700000000')
    expect(readableNotice('Agent execution error: trajectory converted to zero chat messages'))
      .toBe(antigravityProviderError('Agent execution error: trajectory converted to zero chat messages', locale === 'zh' ? 'zh-CN' : 'en')?.summary)
    expect(readableNotice('plain words')).toBe('plain words')
  })

  it('formats TTFB and TPS per agent capability and hides metrics when requests are absent or unsupported', () => {
    const claudeCap = agentDescriptor('claude').capabilities.turnMetrics
    const codexCap = agentDescriptor('codex').capabilities.turnMetrics
    const cursorCap = agentDescriptor('cursor').capabilities.turnMetrics

    const legacy = turn({ durationMs: 3000 })
    expect(shouldShowTurnPerformance(legacy, claudeCap)).toBe(false)
    expect(turnPerformanceText(legacy, claudeCap)).toBe('')
    expect(turnRequestLines(legacy, claudeCap)).toEqual([])
    expect(turnMetricValues(legacy, claudeCap)).toEqual([])

    const cursorTurn = turn({
      durationMs: 2000,
      requests: [{ startedAt: null, firstTextAt: 1000, streamEndedAt: 2000, outputTokens: null }]
    })
    expect(shouldShowTurnPerformance(cursorTurn, cursorCap)).toBe(false)
    expect(turnPerformanceText(cursorTurn, cursorCap)).toBe('')
    expect(turnRequestLines(cursorTurn, cursorCap)).toEqual([])

    const codexMulti = turn({
      durationMs: 6000,
      requests: [
        { startedAt: null, firstTextAt: null, streamEndedAt: null, outputTokens: null, reportedOutputTokens: 20, tpsUnavailable: 'tool-only' },
        { startedAt: null, firstTextAt: 3650, streamEndedAt: 4650, outputTokens: 84, reportedOutputTokens: 104 }
      ]
    })
    const speedWithCoverage = `84.0 tokens/s · ${fill(strings.turnTpsCoverage, { measured: 1, total: 2 })}`
    expect(turnPerformanceText(codexMulti, codexCap)).toBe(fill(strings.turnTps, { value: speedWithCoverage }))
    expect(turnMetricValues(codexMulti, codexCap)).toEqual([{ metric: 'tps', value: speedWithCoverage }])
    expect(turnRequestLines(codexMulti, codexCap)).toEqual([
      `${fill(strings.turnRequestItem, { index: 1 })} · ${fill(strings.requestOutputTokens, { count: 20 })}`,
      `${fill(strings.turnRequestItem, { index: 2 })} · ${fill(strings.turnTps, { value: '84.0 tokens/s' })} · ${fill(strings.requestOutputTokens, { count: 104 })}`
    ])

    const claudeMulti = turn({
      durationMs: 6000,
      requests: [
        { startedAt: 1000, firstTextAt: null, streamEndedAt: null, outputTokens: null },
        { startedAt: 3000, firstTextAt: 3650, streamEndedAt: 4650, outputTokens: 84 }
      ]
    })
    expect(turnPerformanceText(claudeMulti, claudeCap)).toBe([
      fill(strings.turnTtfb, { value: '650 ms' }),
      fill(strings.turnTps, { value: speedWithCoverage })
    ].join(' · '))
    expect(turnMetricValues(claudeMulti, claudeCap)).toEqual([{ metric: 'ttfb', value: '650 ms' }, { metric: 'tps', value: speedWithCoverage }])
    expect(turnRequestLines(claudeMulti, claudeCap)).toEqual([
      fill(strings.turnRequestItem, { index: 1 }),
      `${fill(strings.turnRequestItem, { index: 2 })} · ${fill(strings.turnTtfb, { value: '650 ms' })} · ${fill(strings.turnTps, { value: '84.0 tokens/s' })}`
    ])
  })
})

describe('what a call was given', () => {
  const id = 'fb17b355-1111-4111-8111-111111111111'
  const agents = [{ id, name: '审阅员' }]
  const dispatch = `mcp__antumi__${AGENT_CALL_TOOLS.dispatch}`

  it('names the agent a delegation went to as it is saved, whole or cut off, else by its id', () => {
    expect(toolDetail({ name: dispatch, title: id, description: null }, agents)).toBe('审阅员')
    expect(toolDetail({ name: dispatch, title: 'fb17b355-…', description: null }, agents)).toBe('审阅员')
    expect(toolDetail({ name: dispatch, title: id, description: null }, [])).toBe(id)
    expect(toolDetail({ name: dispatch, title: id, description: null }, null)).toBe(id)
    expect(toolDetail({ name: dispatch, title: 'ignored', description: 'review' }, agents)).toBe('review')
  })

  it('leaves other calls as they are', () => {
    expect(toolDetail({ name: 'Bash', title: id, description: null }, agents)).toBe(id)
  })
})
