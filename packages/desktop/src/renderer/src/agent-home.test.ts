import { beforeEach, describe, expect, it } from 'vitest'
import { AgentProfile, Conversation, createRpcClient, RpcRequest, type RpcConnection } from '@antumi/protocol'
import { agentHome, openAgentHome, resetAgentHome } from './agent-home'
import { useConfirmDialog } from './confirm-dialog'
import { useCore } from './core-store'
import { openPinnedAgent } from './pinned-agents'

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const chat = (n: number, profile: AgentProfile) => Conversation.parse({
  id: id(n), title: profile.name, titleLocked: true, agent: profile.agent, profile, workspacePath: '/project',
  projectPaths: ['/project'], managedWorkspace: false, sessionId: null, createdAt: n, updatedAt: n
})
const agent = AgentProfile.parse({ id: id(1), name: '值班', agent: 'claude', capability: 'develop', archivedAt: null, createdAt: 1, updatedAt: 1 })
const settled: AgentProfile = { ...agent, homeConversationId: id(10) }

// A core that keeps home conversations, answering each call with what `answer` gives for it.
function connect(answer: (method: string) => unknown): string[] {
  const called: string[] = []
  const client = createRpcClient((frame) => {
    const request = RpcRequest.parse(JSON.parse(frame))
    called.push(request.method)
    queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: answer(request.method) })))
  })
  const rpc: RpcConnection = { ...client, features: ['agent-home'], close() {}, closed: new Promise(() => {}) }
  useCore.setState({ rpc })
  return called
}

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  useCore.setState({ agentProfiles: { [agent.id]: agent } })
})

describe('an agent\'s home conversation', () => {
  it('is the one the agent names while it is one still', () => {
    const home = chat(10, settled)
    expect(agentHome(settled, { [home.id]: home })).toEqual(home)
    expect(agentHome(agent, { [home.id]: home })).toBeNull()
    expect(agentHome(settled, {})).toBeNull()
    expect(agentHome(settled, { [home.id]: { ...home, archivedAt: 20 } })).toBeNull()
    expect(agentHome({ ...settled, agent: 'codex' }, { [home.id]: home })).toBeNull()
  })

  it('opens the one known here without asking core, and has core open one where there is none', async () => {
    const home = chat(10, settled)
    const called = connect(() => home)
    await openAgentHome(agent.id)
    expect(called).toEqual(['agentProfiles.openHome'])
    expect(useCore.getState()).toMatchObject({ section: 'conversations', selectedConversationId: home.id, agentProfiles: { [agent.id]: { homeConversationId: home.id } } })
    useCore.setState({ selectedConversationId: null })
    await openAgentHome(agent.id)
    expect(called).toEqual(['agentProfiles.openHome'])
    expect(useCore.getState().selectedConversationId).toBe(home.id)
  })

  it('is where a pinned agent opens, an unsent draft for it left in front', async () => {
    const home = chat(10, settled)
    const latest = chat(11, agent)
    connect(() => home)
    useCore.setState({ conversations: { [latest.id]: latest } })
    openPinnedAgent(agent.id)
    await expect.poll(() => useCore.getState().selectedConversationId).toBe(home.id)
    useCore.setState({ section: 'conversations', conversationDraft: true, draftProfileId: agent.id, selectedConversationId: null })
    openPinnedAgent(agent.id)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(useCore.getState()).toMatchObject({ conversationDraft: true, selectedConversationId: null })
  })

  it('is opened anew only once the user says so', async () => {
    const first = chat(10, settled)
    const second = chat(12, { ...settled, homeConversationId: id(12) })
    useCore.setState({ agentProfiles: { [agent.id]: settled }, conversations: { [first.id]: first } })
    const called = connect(() => second)
    const refused = resetAgentHome(agent.id)
    useConfirmDialog.getState().asking?.answer(false)
    await refused
    expect(called).toEqual([])
    const agreed = resetAgentHome(agent.id)
    useConfirmDialog.getState().asking?.answer(true)
    await agreed
    expect(called).toEqual(['agentProfiles.resetHome'])
    expect(useCore.getState()).toMatchObject({ selectedConversationId: second.id, agentProfiles: { [agent.id]: { homeConversationId: second.id } } })
  })
})
