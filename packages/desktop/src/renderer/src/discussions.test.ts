import { describe, expect, it, vi } from 'vitest'
import { AgentProfile, createRpcClient, DiscussionPreset, type DiscussionPost, type RpcConnection } from '@antumi/protocol'
import { useCore } from './core-store'
import {
  deleteDiscussionPreset,
  discussionPresetDraftSettings,
  discussionProgress,
  memberAsJoining,
  memberProfileUnavailable,
  EVERYONE,
  mentionChoices,
  mentionedMembers,
  mentionQuery,
  mergePosts,
  saveDiscussionPreset,
  saveDiscussionPresetFromDiscussion
} from './discussions'

const post = (sequence: number, patch: Partial<DiscussionPost> = {}): DiscussionPost => ({
  id: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`, discussionId: '00000000-0000-4000-8000-000000000100',
  sequence, round: 1, memberId: null, kind: 'user', text: `p${sequence}`, mentions: [], topic: false, state: 'done', skipped: false, error: null, stage: null, version: null, verdict: null, createdAt: 0, updatedAt: sequence,
  ...patch
})

describe('group chat helpers', () => {
  it('merges posts by id in sequence order, keeping the newest revision', () => {
    const pending = post(2, { state: 'pending', updatedAt: 5 })
    const merged = mergePosts([post(3), pending], [post(1), { ...pending, state: 'done', text: 'said', updatedAt: 9 }])
    expect(merged.map((each) => [each.sequence, each.state])).toEqual([[1, 'done'], [2, 'done'], [3, 'done']])
    expect(mergePosts(merged, [{ ...pending, updatedAt: 1 }])[1]?.text).toBe('said')
  })

  it('reads @names, the longer of two names that share a start first', () => {
    const members = [{ id: 'a', name: 'Claude' }, { id: 'b', name: 'Claude · opus' }, { id: 'c', name: 'Codex' }]
    expect(mentionedMembers('@Claude · opus why?', members)).toEqual(['b'])
    expect(mentionedMembers('@Claude and @Codex', members)).toEqual(['a', 'c'])
    expect(mentionedMembers('no one', members)).toEqual([])
  })

  it('reads @所有人 as every member', () => {
    const members = [{ id: 'a', name: 'Claude' }, { id: 'c', name: 'Codex' }]
    expect(mentionedMembers('@所有人 再想想', members)).toEqual(['a', 'c'])
  })

  it('finds the @ being typed at the caret, as one word after a space or at the start', () => {
    expect(mentionQuery('@Cl', 3)).toEqual({ start: 0, query: 'Cl' })
    expect(mentionQuery('好的 @', 4)).toEqual({ start: 3, query: '' })
    expect(mentionQuery('a@b', 3)).toBeNull()
    expect(mentionQuery('@Claude 你', 9)).toBeNull()
    expect(mentionQuery('@Claude 你', 4)).toEqual({ start: 0, query: 'Cla' })
  })

  it('offers everyone first, then the members a query matches', () => {
    const members = [{ name: 'Claude' }, { name: 'Codex' }]
    expect(mentionChoices(members, '')).toEqual([EVERYONE, ...members])
    expect(mentionChoices(members, 'co')).toEqual([{ name: 'Codex' }])
    expect(mentionChoices(members, '所')).toEqual([EVERYONE])
  })

  it('says where the discussion stands', () => {
    expect(discussionProgress({ state: 'running', step: 'round', round: 2, lastRound: 3, topicStart: 0 })).toBe('第 2 / 3 轮')
    expect(discussionProgress({ state: 'pausing', step: 'round', round: 1, lastRound: 3, topicStart: 0 })).toBe('第 1 / 3 轮 · 本轮结束后暂停')
    expect(discussionProgress({ state: 'running', step: 'summary', round: 2, lastRound: 2, topicStart: 0 })).toBe('总结')
    // A new topic's rounds count from where it began.
    expect(discussionProgress({ state: 'running', step: 'round', round: 4, lastRound: 5, topicStart: 2 })).toBe('第 2 / 3 轮')
    expect(discussionProgress({ state: 'done', step: 'summary', round: 2, lastRound: 2, topicStart: 0 })).toBe('已总结')
  })

  it('says a free chat is answering, summing up, or waiting, never paused', () => {
    const at = (state: 'running' | 'pausing' | 'paused', step: 'round' | 'summary' = 'round') => discussionProgress({ format: 'free', state, step, round: 4, lastRound: 4, topicStart: 0 })
    expect(at('running')).toBe('依次回答中')
    expect(at('pausing')).toBe('依次回答中')
    expect(at('running', 'summary')).toBe('总结中')
    expect(at('paused')).toBe('等你发言')
    expect(at('paused', 'summary')).toBe('等你发言')
  })

  it("says where a review stands by its draft and step", () => {
    const at = (round: number, state: 'running' | 'paused' | 'done' = 'running', step: 'round' | 'summary' = 'round') => discussionProgress({ format: 'review', state, step, round, lastRound: 6, topicStart: 0 })
    expect(at(1)).toBe('起草中')
    expect(at(2)).toBe('第 1 版评审中')
    expect(at(3)).toBe('修订第 2 版')
    expect(at(4, 'paused')).toBe('第 2 版评审中 · 已暂停')
    expect(at(4, 'running', 'summary')).toBe('整理定稿')
    expect(at(4, 'done', 'summary')).toBe('已定稿')
  })

  it('copies preset settings into an independent draft without mutating the saved preset', () => {
    const preset = DiscussionPreset.parse({
      id: '00000000-0000-4000-8000-000000000200',
      name: '架构评审',
      description: '用于方案评审',
      members: [
        { agent: 'codex', modelProvider: 'gateway', model: 'gpt-5', effort: 'high', name: 'Reviewer', role: 'Design' },
        { profileId: '00000000-0000-4000-8000-000000000401', agent: 'claude', model: 'sonnet', effort: 'medium', name: 'Reviewer', role: 'Risks' }
      ],
      chair: 1,
      format: 'review',
      maxRounds: 4,
      anonymous: true,
      requirements: 'Focus on security',
      createdAt: 10,
      updatedAt: 20
    })

    let seq = 1
    const draft = discussionPresetDraftSettings(preset, () => `key-${seq++}`)
    expect(draft).toEqual({
      choice: 'review',
      members: [
        { key: 'key-1', agent: 'codex', modelProvider: 'gateway', model: 'gpt-5', effort: 'high', name: 'Reviewer', role: 'Design' },
        { key: 'key-2', profileId: '00000000-0000-4000-8000-000000000401', agent: 'claude', model: 'sonnet', effort: 'medium', name: 'Reviewer', role: 'Risks' }
      ],
      chair: 1,
      rounds: 4,
      anonymous: true,
      requirements: 'Focus on security'
    })

    // Temporary edits to draft do not alter the source preset.
    draft.members[0]!.name = 'Reviewer A'
    draft.members[0]!.role = 'Temporary override'
    draft.members.pop()
    draft.chair = 0
    draft.requirements = 'Custom'
    expect(preset.members.map((member) => member.name)).toEqual(['Reviewer', 'Reviewer'])
    expect(preset.members[0]?.role).toBe('Design')
    expect(preset.chair).toBe(1)
    expect(preset.requirements).toBe('Focus on security')
  })

  it('updates saved presets in the store through save, saveFromDiscussion, and delete RPCs', async () => {
    const sent: Array<{ id: number; method: string; params: unknown }> = []
    const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
    const rpc: RpcConnection = { ...client, features: ['discussions', 'discussion-presets'], close: vi.fn(), closed: new Promise(() => {}) }
    useCore.setState({ ...useCore.getInitialState(), connection: 'connected', rpc }, true)

    const saved = DiscussionPreset.parse({
      id: '00000000-0000-4000-8000-000000000301',
      name: '核心评审组',
      members: [
        { agent: 'claude', name: 'Reviewer', role: 'Security' },
        { agent: 'codex', name: 'Builder', role: 'Code' }
      ],
      chair: 0,
      createdAt: 10,
      updatedAt: 20
    })

    const saving = saveDiscussionPreset({
      name: saved.name,
      description: '',
      members: saved.members,
      chair: 0,
      format: 'roundtable',
      maxRounds: 3,
      anonymous: false,
      requirements: saved.requirements
    })
    expect(sent[0]?.method).toBe('discussionPresets.save')
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: saved }))
    expect(await saving).toEqual(saved)
    expect(useCore.getState().discussionPresets).toEqual([saved])

    const fromDiscussion = { ...saved, id: '00000000-0000-4000-8000-000000000302', name: '从群聊另存', updatedAt: 30 }
    const savingFrom = saveDiscussionPresetFromDiscussion('00000000-0000-4000-8000-000000000999', fromDiscussion.name, 'desc')
    expect(sent[1]?.method).toBe('discussionPresets.saveFromDiscussion')
    expect(sent[1]?.params).toEqual({ discussionId: '00000000-0000-4000-8000-000000000999', name: '从群聊另存', description: 'desc' })
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, result: fromDiscussion }))
    expect(await savingFrom).toEqual(fromDiscussion)
    expect(useCore.getState().discussionPresets.map((item) => item.id)).toEqual([fromDiscussion.id, saved.id])

    const deleting = deleteDiscussionPreset(saved.id)
    expect(sent[2]?.method).toBe('discussionPresets.delete')
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[2]?.id, result: { ok: true } }))
    expect(await deleting).toEqual({ ok: true })
    expect(useCore.getState().discussionPresets.map((item) => item.id)).toEqual([fromDiscussion.id])
  })

  it('shows a saved agent\'s member as the agent is now, and holds back one whose agent cannot join', () => {
    const id = '00000000-0000-4000-8000-000000000401'
    const reviewer = AgentProfile.parse({ id, name: 'Reviewer', agent: 'codex', model: 'gpt-5', archivedAt: null, createdAt: 0, updatedAt: 0 })
    const picked = { key: 'k', profileId: id, agent: 'claude' as const, model: 'sonnet', effort: 'high', name: 'Old name', role: 'Risks', permissionMode: 'plan' as const }
    expect(memberAsJoining(picked, { [id]: reviewer })).toEqual({ key: 'k', profileId: id, agent: 'codex', model: 'gpt-5', name: 'Reviewer', role: 'Risks', permissionMode: 'plan' })
    expect(memberAsJoining(picked, {})).toBe(picked)
    const custom = { key: 'c', agent: 'claude' as const, name: null, role: '' }
    expect(memberAsJoining(custom, { [id]: reviewer })).toBe(custom)
    expect(memberProfileUnavailable(custom, {})).toBe(false)
    expect(memberProfileUnavailable(picked, { [id]: reviewer })).toBe(false)
    expect(memberProfileUnavailable(picked, {})).toBe(true)
    expect(memberProfileUnavailable(picked, { [id]: AgentProfile.parse({ ...reviewer, archivedAt: 1 }) })).toBe(true)
  })
})
