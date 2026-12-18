import { describe, expect, it } from 'vitest'
import { DEFAULT_DISCUSSION_REQUIREMENTS, Discussion, type DiscussionMember } from './discussion'
import { DiscussionPreset, DiscussionPresetFields, discussionPresetFieldsFrom } from './discussion-preset'
import { CORE_FEATURES, isRpcMethod, rpcNotificationSchemas, rpcSchemas } from './rpc'

const memberA: DiscussionMember = {
  id: '11111111-1111-4111-8111-111111111111',
  conversationId: '22222222-2222-4222-8222-222222222222',
  agent: 'claude',
  modelProvider: 'custom-anthropic',
  model: 'claude-sonnet-4-5',
  effort: 'high',
  permissionMode: 'readOnly',
  name: 'Architecture',
  role: 'Check interfaces and coupling',
  status: 'idle',
  position: 0
}

const memberB: DiscussionMember = {
  id: '33333333-3333-4333-8333-333333333333',
  conversationId: '44444444-4444-4444-8444-444444444444',
  profileId: '66666666-6666-4666-8666-666666666666',
  agent: 'codex',
  modelProvider: null,
  model: null,
  effort: null,
  name: 'Security',
  role: 'Audit auth and persistence',
  status: 'idle',
  position: 1
}

const sampleDiscussion: Discussion = {
  id: '55555555-5555-4555-8555-555555555555',
  title: 'Review API split',
  topic: 'Should we split the read and write endpoints?',
  openingAttachments: { postId: '66666666-6666-4666-8666-666666666666', files: [{ id: `${'a'.repeat(64)}.discussion-text`, name: 'notes.md' }] },
  format: 'review',
  requirements: 'Cite concrete file paths.',
  projectPaths: ['/repo/one', '/repo/two'],
  members: [memberB, memberA],
  formerMembers: [{ ...memberA, id: '77777777-7777-4777-8777-777777777777', name: 'Former', conversationId: '88888888-8888-4888-8888-888888888888' }],
  chairId: memberA.id,
  maxRounds: 2,
  anonymous: true,
  state: 'done',
  step: 'summary',
  round: 2,
  lastRound: 2,
  topicStart: 0,
  pinnedAt: 1000,
  archivedAt: null,
  createdAt: 100,
  updatedAt: 200
}

describe('discussion presets protocol', () => {
  it('declares discussion-presets feature, RPC schemas, and change notification', () => {
    expect(CORE_FEATURES).toContain('discussion-presets')
    const methods = ['discussionPresets.list', 'discussionPresets.save', 'discussionPresets.saveFromDiscussion', 'discussionPresets.delete']
    for (const method of methods) expect(isRpcMethod(method), method).toBe(true)
    expect(Object.keys(rpcSchemas).filter((method) => method.startsWith('discussionPresets.')).sort()).toEqual([...methods].sort())
    const preset = DiscussionPreset.parse({
      id: '99999999-9999-4999-8999-999999999999',
      name: 'Core Review Panel',
      members: [
        { agent: 'claude', model: 'claude-sonnet-4-5', name: 'Architecture', role: 'Check modular boundaries' },
        { agent: 'codex', name: 'Security' }
      ],
      chair: 0,
      createdAt: 1,
      updatedAt: 2
    })
    expect(rpcNotificationSchemas['discussionPresets.changed'].parse({ presets: [preset] }).presets).toHaveLength(1)
  })

  it('rejects an out-of-range chair', () => {
    const chairError = DiscussionPresetFields.safeParse({
      name: 'Invalid chair',
      members: [{ agent: 'claude', name: 'A' }, { agent: 'codex', name: 'B' }],
      chair: 2
    })
    expect(chairError.success).toBe(false)
    if (!chairError.success) {
      expect(chairError.error.issues[0]).toMatchObject({ code: 'custom', params: { reason: 'discussion-preset-chair-invalid' } })
    }
  })

  it.each(['reviewer', 'Reviewer', ' Reviewer '])('accepts group chat member names Reviewer and %j', (name) => {
    const fields = rpcSchemas['discussionPresets.save'].params.parse({
      name: 'Review config',
      members: [{ agent: 'claude', name: 'Reviewer' }, { agent: 'codex', name }],
      chair: 1,
      anonymous: true
    })
    expect(fields.members.map((member) => member.name)).toEqual(['Reviewer', name.trim()])
    expect(fields.chair).toBe(1)
    expect(fields.anonymous).toBe(true)
  })

  it('extracts reusable configuration from a discussion without topic, projects, attachments, or runtime state', () => {
    const fields = discussionPresetFieldsFrom(sampleDiscussion, '  API Review Config  ', '  Saved from review  ')
    expect(fields).toEqual({
      name: 'API Review Config',
      description: 'Saved from review',
      members: [
        { profileId: '66666666-6666-4666-8666-666666666666', agent: 'codex', name: 'Security', role: 'Audit auth and persistence' },
        { agent: 'claude', modelProvider: 'custom-anthropic', model: 'claude-sonnet-4-5', effort: 'high', permissionMode: 'readOnly', name: 'Architecture', role: 'Check interfaces and coupling' }
      ],
      chair: 1,
      format: 'review',
      maxRounds: 2,
      anonymous: true,
      requirements: 'Cite concrete file paths.'
    })
    expect('topic' in fields).toBe(false)
    expect('projectPaths' in fields).toBe(false)
    expect('openingAttachments' in fields).toBe(false)

    // Historical group chats with Reviewer & reviewer save verbatim with original chair index and anonymous setting.
    const cased = discussionPresetFieldsFrom({
      ...sampleDiscussion,
      members: [{ ...memberA, name: 'Reviewer' }, { ...memberB, name: 'reviewer' }],
      chairId: memberB.id,
      anonymous: true
    }, 'Cased History')
    expect(cased.members.map((member) => member.name)).toEqual(['Reviewer', 'reviewer'])
    expect(cased.chair).toBe(1)
    expect(cased.anonymous).toBe(true)

    // Older discussions without explicit requirements default cleanly.
    const legacy = { ...sampleDiscussion, requirements: undefined }
    expect(discussionPresetFieldsFrom(legacy, 'Legacy').requirements).toBe(DEFAULT_DISCUSSION_REQUIREMENTS)
  })
})
