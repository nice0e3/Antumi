import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CODING_RULES_CLOSE,
  CODING_RULES_OPEN,
  type Conversation,
  type ConversationStage
} from '@antumi/protocol'
import { CodingRuleService } from './coding-rule-service'
import { CodingRuleStore } from './coding-rule-store'
import { ConversationStore } from './conversation-store'
import { TaskStore } from './task-store'
import { withoutStartNote } from './agent-prompt'
import { claudeCommand } from './agents/claude/claude-command'
import { codexCommand } from './agents/codex/codex-command'
import { AcpDriver } from './agents/acp/acp-driver'
import { opencodeDialect } from './agents/opencode/opencode-dialect'

const dirs: string[] = []
const stores: CodingRuleStore[] = []
afterEach(async () => {
  for (const store of stores.splice(0)) store.close()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function setup() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-coding-rules-'))
  dirs.push(dir)
  const db = path.join(dir, 'antumi.db')
  // TaskStore runs all SQLite migrations, including coding_rules and conversation_rule_snapshots.
  const tasks = new TaskStore(db)
  tasks.close()
  const store = new CodingRuleStore(db)
  stores.push(store)
  return { dir, db, store }
}

const sampleConversation = (overrides: Partial<Conversation> = {}): Conversation => ({
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Test Chat',
  titleLocked: false,
  agent: 'claude',
  workspacePath: '/repo',
  projectPaths: ['/repo'],
  managedWorkspace: false,
  sessionId: null,
  createdAt: 1000,
  updatedAt: 1000,
  ...overrides
})

const sampleStage = (overrides: Partial<ConversationStage> = {}): ConversationStage => ({
  id: '22222222-2222-4222-8222-222222222222',
  conversationId: '11111111-1111-4111-8111-111111111111',
  agent: 'claude',
  providerSessionId: null,
  sessionId: null,
  receivedSequence: 0,
  startedAt: 1000,
  endedAt: null,
  exitCode: null,
  ...overrides
})

describe('CodingRuleStore and CodingRuleService', () => {
  it('stays strictly zero-overhead when disabled by default', async () => {
    const { store } = await setup()
    const resolveProject = vi.fn(async (folder: string) => folder)
    const snapshotsChanged = vi.fn()
    const service = new CodingRuleService(store, {
      changed: () => {},
      snapshotsChanged,
      resolveProject,
      discoverNative: async () => []
    })

    await service.save({ name: 'Global', content: 'Always run tests.' })
    expect(service.isEnabled()).toBe(false)

    const note = await service.prepareForStage(sampleConversation(), sampleStage(), 0, false)
    expect(note).toBeNull()
    expect(resolveProject).not.toHaveBeenCalled()
    expect(snapshotsChanged).not.toHaveBeenCalled()
    expect(store.snapshots(sampleConversation().id)).toEqual([])
  })

  it('normalizes project rules to main checkout, matches worktrees, freezes snapshot, and detects stale edits', async () => {
    const { store } = await setup()
    const changed = vi.fn()
    const snapshotsChanged = vi.fn()
    const resolveProject = vi.fn(async (folder: string) => folder.includes('worktrees') ? '/main/repo' : folder)
    const service = new CodingRuleService(store, {
      changed,
      snapshotsChanged,
      resolveProject,
      discoverNative: async () => []
    })
    service.setEnabled(true)

    const globalRule = await service.save({ name: 'General', content: 'Prefer small diffs.', scope: 'global', precedence: 'supplement' })
    const projectRule = await service.save({
      name: 'Repo Rule',
      content: 'Run pnpm typecheck before finishing.',
      scope: 'project',
      projectPath: '/main/worktrees/task-1/repo',
      precedence: 'override'
    })
    expect(projectRule.projectPath).toBe('/main/repo')

    // Reorder rules and verify persistence.
    const reordered = service.reorder([projectRule.id, globalRule.id])
    expect(reordered.map((each) => each.id)).toEqual([projectRule.id, globalRule.id])

    const conversation = sampleConversation({ workspacePath: '/main/worktrees/task-2/repo', projectPaths: ['/main/worktrees/task-2/repo'] })
    const stage = sampleStage({ agent: 'codex' })
    const note = await service.prepareForStage(conversation, stage, 100, false)
    expect(note).not.toBeNull()
    expect(note).toContain(CODING_RULES_OPEN)
    expect(note).toContain('Repo Rule')
    expect(note).toContain('General')
    expect(note).toContain(CODING_RULES_CLOSE)
    expect(service.given(conversation.id, stage.id)).toBe(note)
    expect(snapshotsChanged).toHaveBeenCalledWith(conversation.id)

    const beforeEdit = await service.conversationSnapshots(conversation)
    expect(beforeEdit.stages).toHaveLength(1)
    expect(beforeEdit.stages[0]?.delivery).toBe('developer-instructions')
    expect(beforeEdit.stages[0]?.applied.map((each) => each.name)).toEqual(['Repo Rule', 'General'])
    expect(beforeEdit.stages[0]?.stale).toBe(false)

    // Edit an applied rule -> snapshot reports stale: true while keeping its frozen content intact.
    await service.save({ id: globalRule.id, name: 'General', content: 'Prefer tiny, reviewed diffs.', scope: 'global', precedence: 'supplement' })
    const afterEdit = await service.conversationSnapshots(conversation)
    expect(afterEdit.stages[0]?.stale).toBe(true)
    expect(service.given(conversation.id, stage.id)).toBe(note)

    // Deleting conversation removes snapshots.
    service.dropConversation(conversation.id)
    expect(store.snapshots(conversation.id)).toEqual([])
  })

  it('keeps a snapshot fresh when a rule is saved without changes', async () => {
    const { store } = await setup()
    let now = 10_000
    const service = new CodingRuleService(store, {
      changed: () => {},
      snapshotsChanged: () => {},
      resolveProject: async (folder) => folder,
      discoverNative: async () => [],
      now: () => now
    })
    service.setEnabled(true)
    const saved = await service.save({ name: 'Style', content: 'Keep diffs small.', precedence: 'override' })
    const conversation = sampleConversation()
    const stage = sampleStage()
    await service.prepareForStage(conversation, stage, 0, false)
    expect((await service.conversationSnapshots(conversation)).stages[0]?.stale).toBe(false)

    // The edit form is saved again unchanged: only updatedAt moves, so the snapshot stays fresh.
    now += 60_000
    const same = await service.save({
      id: saved.id,
      name: 'Style',
      content: 'Keep diffs small.',
      precedence: 'override',
      trigger: saved.trigger
    })
    expect(same.updatedAt).toBeGreaterThan(saved.updatedAt)
    expect((await service.conversationSnapshots(conversation)).stages[0]?.stale).toBe(false)

    // A real edit flags the snapshot stale.
    await service.save({ id: saved.id, name: 'Style', content: 'Keep diffs tiny.', precedence: 'override' })
    expect((await service.conversationSnapshots(conversation)).stages[0]?.stale).toBe(true)
  })

  it('enforces fail-closed isolation for locked channels, group chats, helpers, conversation opt-out, and profile opt-out', async () => {
    const { store } = await setup()
    const service = new CodingRuleService(store, {
      changed: () => {},
      snapshotsChanged: () => {},
      resolveProject: async (folder) => folder,
      discoverNative: async () => []
    })
    service.setEnabled(true)
    await service.save({ name: 'Strict', content: 'Follow strict coding rules.' })

    const lockedChannel = sampleConversation({
      channel: { channelId: 'c1', platform: 'feishu', open: false, place: 'chat', asker: 'colleague' }
    })
    const openChannel = sampleConversation({
      channel: { channelId: 'c2', platform: 'feishu', open: true, place: 'chat', asker: 'owner' }
    })
    const discussion = sampleConversation({ discussionId: '33333333-3333-4333-8333-333333333333' })
    const helper = sampleConversation({ helperOf: '44444444-4444-4444-8444-444444444444' })
    const optedOut = sampleConversation({ codingRulesDisabled: true })
    const profileOptOut = sampleConversation({
      profile: {
        id: '55555555-5555-4555-8555-555555555555',
        name: 'Writer',
        description: '',
        instructions: 'Write docs',
        agent: 'claude',
        model: null,
        effort: null,
        modelProvider: null,
        capability: 'develop',
        delegationMode: null,
        skills: null,
        mcpServers: null,
        callableProfiles: [],
        callableSquads: [],
        audience: 'user',
        inheritCodingRules: false,
        archivedAt: null,
        createdAt: 1,
        updatedAt: 1
      }
    })

    expect(await service.prepareForStage(lockedChannel, sampleStage({ id: '22222222-2222-4222-8222-222222222201' }), 0, false)).toBeNull()
    expect(await service.prepareForStage(discussion, sampleStage({ id: '22222222-2222-4222-8222-222222222202' }), 0, false)).toBeNull()
    expect(await service.prepareForStage(helper, sampleStage({ id: '22222222-2222-4222-8222-222222222203' }), 0, false)).toBeNull()
    expect(await service.prepareForStage(optedOut, sampleStage({ id: '22222222-2222-4222-8222-222222222204' }), 0, false)).toBeNull()
    expect(await service.prepareForStage(profileOptOut, sampleStage({ id: '22222222-2222-4222-8222-222222222205' }), 0, false)).toBeNull()
    // Open platform conversation runs as the owner's own agent conversation, so rules apply.
    expect(await service.prepareForStage(openChannel, sampleStage({ id: '22222222-2222-4222-8222-222222222206' }), 0, false)).not.toBeNull()
  })

  it('delivers the rendered coding rules cleanly across Claude, Codex, and ACP dual-track channels and strips on import', async () => {
    const { store } = await setup()
    const service = new CodingRuleService(store, {
      changed: () => {},
      snapshotsChanged: () => {},
      resolveProject: async (folder) => folder,
      discoverNative: async () => []
    })
    service.setEnabled(true)
    await service.save({ name: 'No Secrets', content: 'Never log API keys.', precedence: 'override' })

    const note = await service.prepareForStage(sampleConversation(), sampleStage(), 0, false)
    expect(note).not.toBeNull()

    // Tier 1: Claude Code --append-system-prompt
    const claudeCmd = claudeCommand({
      instructions: note!,
      providerSessionId: null,
      resume: false,
      handoffPath: null,
      extraProjects: [],
      todos: false
    })
    const claudeFlagIndex = claudeCmd.args.indexOf('--append-system-prompt')
    expect(claudeFlagIndex).toBeGreaterThan(-1)
    expect(claudeCmd.args[claudeFlagIndex + 1]).toContain('<antumi_rules>')
    expect(claudeCmd.args[claudeFlagIndex + 1]).toContain('Never log API keys.')

    // Tier 2: Codex -c developer_instructions=...
    const codexCmd = codexCommand({
      instructions: note!,
      providerSessionId: null,
      resume: false,
      handoffPath: null,
      extraProjects: [],
      todos: false
    })
    const codexArg = codexCmd.args.find((arg) => arg.startsWith('developer_instructions='))
    expect(codexArg).toBeDefined()
    expect(codexArg).toContain('<antumi_rules>')
    expect(codexArg).toContain('Never log API keys.')

    // Tier 3: ACP dual-track (wire carries rules, logged stays pure user text, slash commands skipped)
    const acp = new AcpDriver(opencodeDialect, 'stage-1', {
      instructions: note!,
      cwd: '/repo',
      extraDirs: [],
      resume: null,
      todos: false
    })
    acp.due().forEach((frame) => acp.apply({ dir: 'out', at: 1, frame }))
    acp.apply({ dir: 'in', at: 2, frame: { id: 'opencode-init', result: { protocolVersion: 1, authMethods: [] } } })
    acp.due().forEach((frame) => acp.apply({ dir: 'out', at: 3, frame }))
    acp.apply({ dir: 'in', at: 4, frame: { id: 'opencode-session', result: { sessionId: 's1', modes: { currentModeId: 'build', availableModes: [{ id: 'build', name: 'Build' }] } } } })

    const slashTurn = acp.send('/compact', [])
    acp.apply({ dir: 'out', at: 5, frame: slashTurn.logged })
    expect(JSON.stringify(slashTurn.wire)).not.toContain('<antumi_rules>')
    acp.apply({ dir: 'in', at: 6, frame: { id: 'opencode-prompt-1', result: { stopReason: 'end_turn' } } })

    const firstTurn = acp.send('Refactor auth middleware', [])
    expect(JSON.stringify(firstTurn.wire)).toContain('<antumi_rules>')
    expect(JSON.stringify(firstTurn.logged)).not.toContain('<antumi_rules>')
    expect(JSON.stringify(firstTurn.logged)).toContain('Refactor auth middleware')

    // Transcript import strips the leading <antumi_rules> block cleanly.
    const wireText = `${note!}\n\nRefactor auth middleware`
    expect(withoutStartNote(wireText)).toBe('Refactor auth middleware')
  })

  it('reads only discovered native rule files for import and rejects arbitrary paths', async () => {
    const { dir, store } = await setup()
    const allowed = path.join(dir, 'GEMINI.md')
    const secret = path.join(dir, 'secret.txt')
    await writeFile(allowed, '\uFEFF# Antigravity Rules\nKeep diffs small.\n')
    await writeFile(secret, 'top-secret')

    const service = new CodingRuleService(store, {
      changed: () => {},
      snapshotsChanged: () => {},
      resolveProject: async (folder) => folder,
      discoverNative: async () => [{
        path: allowed,
        displayPath: '~/.gemini/GEMINI.md',
        scope: 'user',
        kind: 'GEMINI.md',
        agents: ['antigravity', 'gemini'],
        bytes: 38
      }]
    })

    const read = await service.readNativeFile(allowed, [])
    expect(read).toEqual({
      path: allowed,
      displayPath: '~/.gemini/GEMINI.md',
      content: '# Antigravity Rules\nKeep diffs small.\n'
    })
    await expect(service.readNativeFile(secret, [])).rejects.toMatchObject({ reason: 'coding-rule-native-not-found' })
  })

  it('persists per-conversation codingRuleIds and applies only selected rules without false staleness', async () => {
    const { db, store } = await setup()
    const conversationStore = new ConversationStore(db)
    try {
      const service = new CodingRuleService(store, {
        changed: () => {},
        snapshotsChanged: () => {},
        resolveProject: async (folder) => folder,
        discoverNative: async () => []
      })
      service.setEnabled(true)

      const ruleA = await service.save({ name: 'Rule A', content: 'Always use strict types.' })
      const ruleB = await service.save({ name: 'Rule B', content: 'Prefer functional style.' })
      const rulePaused = await service.save({ name: 'Paused Rule', content: 'Special release checklist.', enabled: false })

      const created = conversationStore.create('claude', '/repo', ['/repo'])
      conversationStore.setCodingRuleIds(created.id, [ruleA.id, rulePaused.id])
      const loaded = conversationStore.get(created.id)
      expect(loaded?.codingRuleIds).toEqual([ruleA.id, rulePaused.id])

      const preview = await service.preview({
        projectPaths: ['/repo'],
        agent: 'claude',
        workMode: 'develop',
        selectedRuleIds: [ruleA.id, rulePaused.id]
      })
      expect(preview.applied.map((each) => each.id)).toEqual([ruleA.id, rulePaused.id])
      expect(preview.unmatched).toEqual([
        expect.objectContaining({ id: ruleB.id, reason: 'conversation-deselected' })
      ])

      const stage = sampleStage({ conversationId: created.id })
      const note = await service.prepareForStage(loaded!, stage, 0, false)
      expect(note).toContain('Rule A')
      expect(note).toContain('Paused Rule')
      expect(note).not.toContain('Rule B')

      const snapshots = await service.conversationSnapshots(loaded!)
      expect(snapshots.stages).toHaveLength(1)
      expect(snapshots.stages[0]?.applied.map((each) => each.id)).toEqual([ruleA.id, rulePaused.id])
      expect(snapshots.stages[0]?.stale).toBe(false)
    } finally {
      conversationStore.close()
    }
  })

  it('gives a resumed session the rules it began with, however long ago and whatever changed since', async () => {
    const { store } = await setup()
    let now = 10_000
    const service = new CodingRuleService(store, {
      changed: () => {},
      snapshotsChanged: () => {},
      resolveProject: async (folder) => folder,
      discoverNative: async () => [],
      now: () => now
    })
    service.setEnabled(true)

    const saved = await service.save({ name: 'Style', content: 'Version 1 rule text.' })
    const conversation = sampleConversation()
    const stage1 = sampleStage({ id: '22222222-2222-4222-8222-222222222211' })
    const note1 = await service.prepareForStage(conversation, stage1, 0, false)
    expect(note1).toContain('Version 1 rule text.')

    // A day later, the rule edited: the session still holds what it was started with.
    now += 24 * 60 * 60_000
    await service.save({ id: saved.id, name: 'Style', content: 'Version 2 rule text.' })
    const stage2 = sampleStage({ id: '22222222-2222-4222-8222-222222222212' })
    expect(await service.prepareForStage(conversation, stage2, 0, false, stage1.id)).toBe(note1)
    expect(service.given(conversation.id, stage2.id)).toBe(note1)
    const shown = await service.conversationSnapshots(conversation)
    expect(shown.stages.map((each) => [each.stageId, each.stale])).toEqual([[stage1.id, true], [stage2.id, true]])
    expect(shown.stages[1]?.applied[0]?.content).toBe('Version 1 rule text.')

    // A new session takes the rules as they are now.
    const stage3 = sampleStage({ id: '22222222-2222-4222-8222-222222222213' })
    expect(await service.prepareForStage(conversation, stage3, 0, false)).toContain('Version 2 rule text.')
    expect((await service.conversationSnapshots(conversation)).stages.map((each) => each.stageId)).toEqual([stage1.id, stage2.id, stage3.id])
  })

  it('claims no rules for a resumed session that began without any', async () => {
    const { store } = await setup()
    const service = new CodingRuleService(store, {
      changed: () => {},
      snapshotsChanged: () => {},
      resolveProject: async (folder) => folder,
      discoverNative: async () => []
    })
    const conversation = sampleConversation()
    // Started with the feature off, then turned on with a rule saved.
    const stage1 = sampleStage({ id: '22222222-2222-4222-8222-222222222221' })
    expect(await service.prepareForStage(conversation, stage1, 0, false)).toBeNull()
    service.setEnabled(true)
    await service.save({ name: 'Style', content: 'Rule text.' })

    const stage2 = sampleStage({ id: '22222222-2222-4222-8222-222222222222' })
    expect(await service.prepareForStage(conversation, stage2, 0, false, stage1.id)).toBeNull()
    // Resumed with no stage known to have run the session.
    const stage3 = sampleStage({ id: '22222222-2222-4222-8222-222222222223' })
    expect(await service.prepareForStage(conversation, stage3, 0, false, null)).toBeNull()
    expect(service.given(conversation.id, stage2.id)).toBeNull()
    expect((await service.conversationSnapshots(conversation)).stages).toEqual([])
  })

  it('carries a stage\'s snapshot to its copy in a fork, which the fork\'s session goes on with', async () => {
    const { store } = await setup()
    const service = new CodingRuleService(store, {
      changed: () => {},
      snapshotsChanged: () => {},
      resolveProject: async (folder) => folder,
      discoverNative: async () => []
    })
    service.setEnabled(true)
    await service.save({ name: 'Style', content: 'Rule text.' })
    const source = sampleConversation()
    const cut = sampleStage({ id: '22222222-2222-4222-8222-222222222231' })
    const note = await service.prepareForStage(source, cut, 0, false)

    const fork = sampleConversation({ id: '11111111-1111-4111-8111-111111111112' })
    const copy = sampleStage({ id: '22222222-2222-4222-8222-222222222232', conversationId: fork.id })
    service.copySnapshot({ conversationId: source.id, stageId: cut.id }, { conversationId: fork.id, stageId: copy.id })
    const forked = sampleStage({ id: '22222222-2222-4222-8222-222222222233', conversationId: fork.id })
    expect(await service.prepareForStage(fork, forked, 0, false, copy.id)).toBe(note)
    expect((await service.conversationSnapshots(fork)).stages.map((each) => each.stageId)).toEqual([copy.id, forked.id])
    // The source keeps its own.
    expect((await service.conversationSnapshots(source)).stages.map((each) => each.stageId)).toEqual([cut.id])
  })
})
