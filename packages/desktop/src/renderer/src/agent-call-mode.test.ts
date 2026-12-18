import { describe, expect, it, vi } from 'vitest'
import { AgentCall, AgentProfile, Conversation } from '@antumi/protocol'
import { callModeText } from './agent-call-mode'

vi.mock('./core-store', () => ({ perform: vi.fn(), useCore: () => undefined }))

const uuid = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`
const profile = AgentProfile.parse({ id: uuid(1), name: 'Dev', agent: 'claude', capability: 'develop', archivedAt: null, createdAt: 1, updatedAt: 1 })
const call = (over: Partial<AgentCall> = {}) => AgentCall.parse({
  id: uuid(2), parentId: uuid(3), conversationId: uuid(4), profile, instruction: 'fix it', permissionMode: 'acceptEdits', readOnly: false,
  state: 'running', result: null, error: null, delivered: false, createdAt: 1, updatedAt: 1, ...over
})
const caller = (permissionMode: string) => Conversation.parse({
  id: uuid(3), title: 'c', titleLocked: false, agent: 'claude', projectPaths: ['/p'], workspacePath: '/p', managedWorkspace: false, sessionId: null, createdAt: 0, updatedAt: 0,
  chatOptions: { permissionMode, model: null, effort: null }
})

describe('a member\'s mode in the delegation record', () => {
  it('says the mode and where it came from, marking an open one narrower than its caller now', () => {
    const followed = callModeText(call({ modeSource: 'caller' }), caller('acceptEdits'))
    expect(followed.text).toContain('跟主会话')
    expect(followed.narrower).toBe(false)
    expect(callModeText(call({ modeSource: 'picked' }), caller('bypass'))).toMatchObject({ text: expect.stringContaining('主 Agent 指定'), narrower: true })
    expect(callModeText(call({ modeSource: 'picked', state: 'completed' }), caller('bypass')).narrower).toBe(false)
  })
  it('says the mode a member runs in where it has not taken the call\'s yet, and when it will', () => {
    const member = Conversation.parse({ ...caller('acceptEdits'), id: uuid(4) })
    const refused = callModeText(call({ modeSource: 'caller', permissionMode: 'bypass' }), caller('bypass'), member)
    expect(refused.text).toMatch(/·.*下次启动起为/)
    expect(refused.narrower).toBe(true)
    expect(callModeText(call({ modeSource: 'caller', permissionMode: 'acceptEdits' }), caller('acceptEdits'), member).text).not.toContain('下次启动')
  })
  it('says only the mode for a call from an older core', () => {
    expect(callModeText(call(), caller('acceptEdits')).text).not.toContain('·')
  })
})
