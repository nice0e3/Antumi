import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AgentProfileFields,
  ConfigTransferBundle,
  DiscussionPreset,
  DiscussionPresetFields,
  SquadFields,
  type AgentProfile as Profile,
  type ModelProvider,
  type Squad as Team
} from '@antumi/protocol'
import { ConfigImportStore, ConfigTransferService } from './config-transfer'
import { AgentProfileStore } from './agent-profile-store'
import { ChatCommandStore } from './chat-commands'
import { CredentialStore } from './credential-store'
import { DiscussionPresetStore } from './discussion-preset-store'
import { McpServerStore } from './mcp-servers'
import { ModelProviderStore } from './model-providers'
import { SquadStore } from './squad-store'
import { TaskStore } from './task-store'

const LEAD = '44444444-4444-4444-8444-444444444444'
const DEV = '55555555-5555-4555-8555-555555555555'
const API_KEY = 'sk-source-secret-key-1234'
const MCP_TOKEN = 'ghp_source_mcp_token_1234'
const HEADER_VALUE = 'source-header-value-1234'
const model = { id: 'model-one', label: 'Model One', contextWindow: null, maxOutput: null, efforts: [] }
const models = [model]

let harnesses: Array<{ dir: string; close: () => void }> = []

function harness(version = 'test') {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-config-portable-'))
  let clock = 1_000
  const now = () => clock++
  const registry = new ConfigImportStore(path.join(dir, 'config-imports.json'))
  const knownPaths = new Set<string>()
  const checkedPaths: string[] = []
  const database = path.join(dir, 'antumi.db')
  const tasks = new TaskStore(database)
  const commandStore = new ChatCommandStore(database, () => {}, now)
  const profileStore = new AgentProfileStore(database, now)
  const squadStore = new SquadStore(database, now)
  const presetStore = new DiscussionPresetStore(database, now)
  const credentials = new CredentialStore(path.join(dir, 'credentials.json'))
  let providerSeq = 0
  const providerPrefix = randomUUID().slice(0, 8)
  const providers = new ModelProviderStore(path.join(dir, 'model-providers.json'), credentials, () => {}, (kind) => `${kind}-${providerPrefix}-${++providerSeq}`)
  const mcp = new McpServerStore(path.join(dir, 'mcp-servers.json'), credentials)
  const profiles = {
    list: () => profileStore.list(),
    saved: (id: string) => profileStore.find(id),
    groups: () => profileStore.groups(),
    saveGroup: (name: string) => profileStore.saveGroup(name),
    save: (fields: AgentProfileFields, id?: string, groupId?: string | null, options: { createWithId?: boolean } = {}): Profile =>
      profileStore.save(fields, id, groupId ?? null, options)
  }
  const team = {
    list: () => squadStore.list(),
    create: async (fields: SquadFields, id?: string): Promise<Team> => squadStore.create(fields, id),
    update: async (id: string, fields: SquadFields): Promise<Team> => squadStore.update(id, fields)
  }
  const presetService = {
    list: () => presetStore.list(),
    save: (fields: DiscussionPresetFields, id?: string, options: { createWithId?: boolean } = {}): DiscussionPreset => presetStore.save(fields, id, options)
  }
  const service = new ConfigTransferService({
    profiles, squads: team, presets: presetService, chatCommands: commandStore, providers, mcp, registry,
    version, platform: 'test', now, isDirectory: (candidate) => {
      checkedPaths.push(candidate)
      return knownPaths.has(candidate)
    }
  })
  const close = () => { presetStore.close(); squadStore.close(); profileStore.close(); commandStore.close(); tasks.close() }
  const harness = {
    dir, close, registry, knownPaths, checkedPaths,
    get agents() { return profileStore.list() },
    get squads() { return squadStore.list() },
    get presets() { return presetStore.list() },
    get commands() { return commandStore.list() },
    credentials, providers, mcp, profiles, team, presetService, commandStore, service
  }
  harnesses.push(harness)
  return harness
}

type Harness = ReturnType<typeof harness>

async function seedSource(h: Harness): Promise<{ content: string; provider: ModelProvider; reviewerId: string; commandId: string }> {
  const provider = await h.providers.save({
    id: null, name: 'Gateway', preset: 'custom', apiKey: API_KEY, agents: ['claude'],
    anthropic: { baseUrl: 'https://gateway.example.com/anthropic', auth: 'api_key', env: {} }, openai: null,
    models, defaultModel: 'model-one', smallModel: 'model-one',
    headers: { 'X-Client': HEADER_VALUE }, smallJobs: 'off'
  })
  await h.mcp.save({
    name: 'github', previousName: null, enabled: true, agents: ['claude'],
    transport: { type: 'stdio', command: 'npx', args: ['-y', 'server-github'], cwd: '/source/mcp', env: [{ key: 'GITHUB_TOKEN', value: MCP_TOKEN }] }
  })
  await h.mcp.save({
    name: 'remote', previousName: null, enabled: true, agents: ['claude'],
    transport: {
      type: 'http',
      // Stored as accepted today: the export must drop the userinfo, not the address or its path.
      url: 'https://user:pass@remote.example.com/mcp?tenant=one',
      headers: [{ key: 'X-Token', value: HEADER_VALUE }]
    }
  })
  const reviewer = h.profiles.save({
    name: 'Reviewer', agent: 'claude', capability: 'readOnly', modelProvider: provider.id, mcpServers: ['github'],
    description: 'Reviews changes carefully.', instructions: 'Read every diff and cite the line.',
    projectPaths: ['/source/project'], skills: [{ repo: 'repo-one', skill: 'skill-one' }]
  })
  const dev = h.profiles.save({ name: 'Dev', agent: 'claude', capability: 'develop', instructions: 'Write the code.', callableProfiles: [reviewer.id] })
  const squad = await h.team.create({
    name: 'Team', description: 'A team that ships.', instructions: 'Review first, then develop.',
    leaderId: LEAD,
    members: [
      { id: LEAD, profileId: reviewer.id, name: 'Lead', agent: 'claude', capability: 'readOnly', role: 'Leads the review', modelProvider: provider.id },
      { id: DEV, profileId: dev.id, name: 'Developer', agent: 'claude', capability: 'develop', role: 'Writes the change' }
    ]
  })
  h.profiles.save({
    name: 'Reviewer', agent: 'claude', capability: 'readOnly', modelProvider: provider.id, mcpServers: ['github'],
    description: 'Reviews changes carefully.', instructions: 'Read every diff and cite the line.',
    projectPaths: ['/source/project'], skills: [{ repo: 'repo-one', skill: 'skill-one' }],
    callableProfiles: [dev.id], callableSquads: [squad.id]
  }, reviewer.id)
  h.presetService.save({
    name: 'Round', description: 'A review panel.', chair: 0,
    requirements: 'Quote the code you discuss.',
    members: [
      { profileId: reviewer.id, agent: 'claude', name: 'Lead', role: 'Chairs the panel' },
      { profileId: dev.id, agent: 'claude', name: 'Developer', role: 'Explains the change' }
    ]
  })
  const command = h.commandStore.save({ name: 'review', description: 'Review a patch', prompt: 'Review $ARGUMENTS', projectPath: '/source/project' })
  const bundle = h.service.export()
  return { content: JSON.stringify(bundle), provider, reviewerId: reviewer.id, commandId: command.id }
}

afterEach(() => {
  for (const h of harnesses) { h.close(); rmSync(h.dir, { recursive: true, force: true }) }
  harnesses = []
})

describe('portable config transfer', () => {
  it('exports the user text and settings, and never a credential value', async () => {
    const source = harness()
    const { content } = await seedSource(source)
    const bundle = ConfigTransferBundle.parse(JSON.parse(content))

    const reviewer = bundle.agents.find((agent) => agent.fields.name === 'Reviewer')
    expect(reviewer?.fields).toMatchObject({
      description: 'Reviews changes carefully.',
      instructions: 'Read every diff and cite the line.'
    })
    expect(bundle.squads[0]?.fields).toMatchObject({
      description: 'A team that ships.',
      instructions: 'Review first, then develop.'
    })
    expect(bundle.squads[0]?.fields.members.map((member) => member.role)).toEqual(['Leads the review', 'Writes the change'])
    expect(bundle.discussionPresets[0]?.fields).toMatchObject({
      description: 'A review panel.',
      requirements: 'Quote the code you discuss.'
    })
    expect(bundle.discussionPresets[0]?.fields.members.map((member) => member.role)).toEqual(['Chairs the panel', 'Explains the change'])
    expect(bundle.chatCommands[0]?.fields).toMatchObject({ description: 'Review a patch', prompt: 'Review $ARGUMENTS' })
    expect(bundle.modelProviders[0]?.anthropic?.baseUrl).toBe('https://gateway.example.com/anthropic')
    expect(bundle.modelProviders[0]?.models[0]?.label).toBe('Model One')
    expect(bundle.modelProviders[0]?.headers).toEqual(['X-Client'])
    expect(bundle.mcpServers.find((server) => server.name === 'github')?.transport).toEqual({
      type: 'stdio', command: 'npx', args: ['-y', 'server-github'], cwd: '/source/mcp', envKeys: ['GITHUB_TOKEN']
    })
    expect(bundle.mcpServers.find((server) => server.name === 'remote')?.transport).toEqual({
      type: 'http', url: 'https://remote.example.com/mcp?tenant=one', headerKeys: ['X-Token']
    })

    expect(content).not.toContain(API_KEY)
    expect(content).not.toContain(MCP_TOKEN)
    expect(content).not.toContain(HEADER_VALUE)
    expect(content).not.toContain('user:pass@')
  })

  it('imports under the same ids, keeps every reference, and updates on a second import', async () => {
    const source = harness()
    const { content, provider, reviewerId } = await seedSource(source)
    const bundle = ConfigTransferBundle.parse(JSON.parse(content))
    const target = harness()
    target.knownPaths.add('/target/project')
    target.knownPaths.add('/target/mcp')
    const pathMappings = [
      { from: '/source/project', to: '/target/project' },
      { from: '/source/mcp', to: '/target/mcp' }
    ]

    const preview = target.service.preview(content, { pathMappings })
    expect(preview.items.every((item) => item.action === 'create')).toBe(true)
    const result = await target.service.import({ token: preview.token, pathMappings })
    expect(result.failed).toEqual([])
    expect(result.skipped).toEqual([])

    const reviewer = target.profiles.list().find((profile) => profile.name === 'Reviewer')
    const dev = target.profiles.list().find((profile) => profile.name === 'Dev')
    const squad = target.squads[0]
    const preset = target.presets[0]
    const command = target.commands[0]
    expect(reviewer?.id).toBe(bundle.agents.find((agent) => agent.fields.name === 'Reviewer')?.sourceId)
    expect(reviewer?.description).toBe('Reviews changes carefully.')
    expect(reviewer?.instructions).toBe('Read every diff and cite the line.')
    expect(reviewer?.modelProvider).toBe(provider.id)
    expect(reviewer?.callableProfiles).toEqual([dev?.id])
    expect(reviewer?.callableSquads).toEqual([squad?.id])
    expect(reviewerId).toBe(reviewer?.id)
    expect(squad?.id).toBe(bundle.squads[0]?.sourceId)
    expect(squad?.leaderId).toBe(LEAD)
    expect(squad?.members.map((member) => [member.id, member.role, member.profileId])).toEqual([
      [LEAD, 'Leads the review', reviewer?.id],
      [DEV, 'Writes the change', dev?.id]
    ])
    expect(preset?.id).toBe(bundle.discussionPresets[0]?.sourceId)
    expect(preset?.members.map((member) => [member.role, member.profileId])).toEqual([
      ['Chairs the panel', reviewer?.id],
      ['Explains the change', dev?.id]
    ])
    expect(command?.id).toBe(bundle.chatCommands[0]?.sourceId)
    expect(command).toMatchObject({ prompt: 'Review $ARGUMENTS', description: 'Review a patch', projectPath: '/target/project' })
    expect(target.mcp.list().find((server) => server.name === 'github')?.transport).toMatchObject({ args: ['-y', 'server-github'], cwd: '/target/mcp' })

    const again = target.service.preview(content, { pathMappings })
    expect(again.items.every((item) => item.action === 'update')).toBe(true)
    const second = await target.service.import({ token: again.token, pathMappings })
    expect(second.failed).toEqual([])
    expect(target.profiles.list()).toHaveLength(2)
    expect(target.squads).toHaveLength(1)
    expect(target.presets).toHaveLength(1)
    expect(target.commands).toHaveLength(1)
    expect(target.providers.list()).toHaveLength(1)
    expect(target.mcp.list()).toHaveLength(2)
  })

  it('keeps a same-named entry with another id, or overwrites it and remaps the references', async () => {
    const source = harness()
    const { content } = await seedSource(source)
    const target = harness()
    target.knownPaths.add('/target/project')
    target.knownPaths.add('/target/mcp')
    const pathMappings = [{ from: '/source/project', to: '/target/project' }, { from: '/source/mcp', to: '/target/mcp' }]
    const localProvider = await target.providers.save({
      id: null, name: 'Gateway', preset: 'custom', apiKey: 'sk-local-key-9999', agents: ['claude'],
      anthropic: { baseUrl: 'https://gateway.example.com/anthropic', auth: 'api_key', env: {} }, openai: null,
      models, defaultModel: 'model-one', smallModel: 'model-one'
    })
    const localReviewer = target.profiles.save({
      name: 'Reviewer', agent: 'claude', capability: 'readOnly', description: 'Local reviewer.', instructions: 'Local instructions.'
    })

    const kept = target.service.preview(content, { pathMappings })
    expect(kept.items.filter((item) => item.action === 'conflict').map((item) => item.name)).toEqual(expect.arrayContaining(['Gateway', 'Reviewer']))
    const keepResult = await target.service.import({
      token: kept.token,
      pathMappings,
      conflicts: kept.items.filter((item) => item.action === 'conflict').map((item) => ({ category: item.category, sourceId: item.sourceId, choice: 'keep' as const }))
    })
    expect(target.providers.list()[0]).toMatchObject({ id: localProvider.id, name: 'Gateway' })
    expect(target.profiles.saved(localReviewer.id)).toMatchObject({ description: 'Local reviewer.', instructions: 'Local instructions.' })
    expect(keepResult.imported.some((entry) => entry.category === 'agents' && entry.targetId === localReviewer.id)).toBe(false)

    const overwritten = target.service.preview(content, { pathMappings })
    const result = await target.service.import({
      token: overwritten.token,
      pathMappings,
      conflicts: overwritten.items.filter((item) => item.action === 'conflict').map((item) => ({ category: item.category, sourceId: item.sourceId, choice: 'overwrite' as const }))
    })
    expect(result.failed).toEqual([])
    expect(target.providers.list()).toHaveLength(1)
    expect(target.providers.list()[0]?.id).toBe(localProvider.id)
    expect(target.profiles.saved(localReviewer.id)?.description).toBe('Reviews changes carefully.')
    const agent = target.profiles.list().find((profile) => profile.name === 'Dev')
    expect(agent?.modelProvider).toBeNull()
    const linked = target.profiles.list().find((profile) => profile.description === 'Reviews changes carefully.')
    expect(linked?.modelProvider).toBe(localProvider.id)

    const again = target.service.preview(content, { pathMappings })
    expect(again.items.every((item) => item.action === 'update')).toBe(true)
  })

  it('keeps the local key only while the address is the same, and the MCP secret only while the destination is', async () => {
    const source = harness()
    const { content } = await seedSource(source)
    const target = harness()
    await target.service.import({ token: target.service.preview(JSON.stringify(source.service.export(['modelProviders']))).token })
    const local = target.providers.list()[0]
    if (!local) throw new Error('provider was not created')
    await target.providers.save({
      id: local.id, name: 'Gateway', preset: 'custom', apiKey: 'sk-target-key-9999', agents: ['claude'],
      anthropic: { baseUrl: 'https://gateway.example.com/anthropic', auth: 'api_key', env: {} }, openai: null,
      models, defaultModel: 'model-one', smallModel: 'model-one'
    })
    await target.mcp.save({
      name: 'github', previousName: null, enabled: true, agents: ['claude'],
      transport: { type: 'stdio', command: 'npx', args: ['-y', 'server-github'], cwd: '/source/mcp', env: [{ key: 'GITHUB_TOKEN', value: 'local-token-value' }] }
    })
    await target.mcp.setEnabled('github', true)
    const same = target.service.preview(content)
    const sameResult = await target.service.import({ token: same.token })
    expect(sameResult.failed).toEqual([])
    expect(target.providers.resolve(local.id)?.apiKey).toBe('sk-target-key-9999')
    expect(target.mcp.resolve('github')?.transport).toMatchObject({ env: { GITHUB_TOKEN: 'local-token-value' } })
    expect(target.mcp.list().find((server) => server.name === 'github')?.enabled).toBe(true)

    const changed = ConfigTransferBundle.parse(JSON.parse(content))
    changed.modelProviders[0]!.anthropic = { baseUrl: 'https://changed.example.com/anthropic', auth: 'api_key', env: {} }
    const github = changed.mcpServers.find((server) => server.name === 'github')
    if (!github || github.transport.type !== 'stdio') throw new Error('github transport missing')
    github.transport.args = ['-y', 'server-github-v2']
    const changedContent = JSON.stringify(changed)
    const preview = target.service.preview(changedContent)
    expect(preview.items.find((item) => item.category === 'mcpServers' && item.sourceId === 'github')).toMatchObject({ action: 'conflict' })
    const result = await target.service.import({ token: preview.token, conflicts: [{ category: 'mcpServers', sourceId: 'github', choice: 'overwrite' }] })
    expect(result.failed).toEqual([])
    expect(target.providers.resolve(local.id)).toBeNull()
    expect(target.providers.list()[0]?.hasKey).toBe(false)
    expect(target.mcp.resolve('github')?.transport).toEqual(expect.objectContaining({ env: {} }))
    expect(result.notes).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'credential-missing', message: expect.stringContaining('API Key') }),
      expect.objectContaining({ code: 'transport-disabled' })
    ]))
  })

  it('asks for an upgrade when a newer app wrote a value this one does not know', () => {
    const target = harness('0.23.1')
    const file = { schemaVersion: 1, kind: 'antumi-config', createdAt: 1, source: { appVersion: '0.24.0' }, agents: [{ sourceId: '00000000-0000-4000-8000-000000000001', groupName: null, fields: { name: 'New', agent: 'future-agent' } }] }
    expect(() => target.service.preview(JSON.stringify(file))).toThrow(expect.objectContaining({ reason: 'config-transfer-newer' }))
    const same = { ...file, source: { appVersion: '0.23.1' } }
    expect(() => target.service.preview(JSON.stringify(same))).toThrow(expect.objectContaining({ reason: 'config-transfer-invalid' }))
  })

  it('warns about full-access members in teams and group chat presets', async () => {
    const source = harness()
    const reviewer = source.profiles.save({ name: 'Reviewer', agent: 'claude' })
    const team = await source.team.create({
      name: 'Team', description: '', instructions: '', leaderId: LEAD,
      members: [
        { id: LEAD, profileId: reviewer.id, name: 'Lead', agent: 'claude', capability: 'readOnly', role: '', permissionMode: 'ask' },
        { id: DEV, name: 'Dev', agent: 'claude', capability: 'develop', role: '', permissionMode: 'bypass' }
      ]
    })
    const preset = source.presetService.save({
      name: 'Panel', chair: 0,
      members: [
        { profileId: reviewer.id, agent: 'claude', name: 'Lead', permissionMode: 'ask' },
        { agent: 'claude', name: 'Dev', permissionMode: 'bypass' }
      ]
    })
    const target = harness()
    const preview = target.service.preview(JSON.stringify(source.service.export(['squads', 'discussionPresets'])))
    for (const id of [team.id, preset.id]) {
      const notes = preview.items.find((item) => item.sourceId === id)?.notes.filter((note) => note.code === 'permission-change')
      expect(notes).toEqual([{ code: 'permission-change', message: expect.stringMatching(/1 名成员.*完全访问/) }])
    }
  })

  it('keeps references to entries the file does not carry, found by their original ids', async () => {
    const source = harness()
    const seeded = await seedSource(source)
    const squadDocument = source.service.export(['squads'])
    const agentDocument = source.service.export(['agents'])
    // The same export without the agent the other one calls: a file that only names it.
    agentDocument.agents = agentDocument.agents.filter((agent) => agent.fields.name !== 'Dev')
    const target = harness()
    const provider = await target.providers.save({
      id: null, name: seeded.provider.name, preset: 'custom', apiKey: 'sk-target-key', agents: ['claude'],
      anthropic: seeded.provider.anthropic, openai: seeded.provider.openai, gemini: seeded.provider.gemini,
      models: seeded.provider.models, defaultModel: seeded.provider.defaultModel, smallModel: seeded.provider.smallModel,
      headers: seeded.provider.headers, smallJobs: seeded.provider.smallJobs
    }, { id: seeded.provider.id })
    const reviewer = source.profiles.list().find((profile) => profile.name === 'Reviewer')
    const dev = source.profiles.list().find((profile) => profile.name === 'Dev')
    const squad = source.squads[0]
    if (!reviewer || !dev || !squad) throw new Error('source seed is incomplete')
    const savedReviewer = target.profiles.save(AgentProfileFields.parse(reviewer), reviewer.id, null, { createWithId: true })
    const savedDev = target.profiles.save(AgentProfileFields.parse(dev), dev.id, null, { createWithId: true })
    const savedSquad = await target.team.create(SquadFields.parse(squad), squad.id)

    // Importing only the team: its members still name the agents and provider this home has.
    const preview = target.service.preview(JSON.stringify(squadDocument))
    const result = await target.service.import({ token: preview.token })
    expect(result.failed).toEqual([])
    const imported = target.squads.find((each) => each.id === savedSquad.id)
    expect(imported?.members.map((member) => [member.profileId, member.modelProvider])).toEqual([
      [savedReviewer.id, provider.id],
      [savedDev.id, undefined]
    ])

    // Importing only the agents: the provider, the callable agent and team stay as this home has them.
    const again = target.service.preview(JSON.stringify(agentDocument))
    const second = await target.service.import({ token: again.token })
    expect(second.failed).toEqual([])
    const importedReviewer = target.profiles.saved(savedReviewer.id)
    expect(importedReviewer).toMatchObject({
      modelProvider: provider.id,
      callableProfiles: [savedDev.id],
      callableSquads: [savedSquad.id]
    })
  })

  it('prefers an exact id to a saved overwrite mapping', async () => {
    const source = harness()
    const { content, provider } = await seedSource(source)
    const bundle = ConfigTransferBundle.parse(JSON.parse(content))
    const target = harness()
    const direct = await target.providers.save({
      id: null, name: 'A different local name', preset: 'custom', apiKey: 'sk-target-key', agents: ['claude'],
      anthropic: provider.anthropic, openai: provider.openai, gemini: provider.gemini,
      models: provider.models, defaultModel: provider.defaultModel, smallModel: provider.smallModel
    }, { id: provider.id })
    const other = await target.providers.save({
      id: null, name: 'Somewhere else', preset: 'custom', apiKey: 'sk-other-key', agents: ['claude'],
      anthropic: provider.anthropic, openai: provider.openai, gemini: provider.gemini,
      models: provider.models, defaultModel: provider.defaultModel, smallModel: provider.smallModel
    })
    // A mapping recorded by an older import must not beat the id the file itself names.
    target.registry.set('modelProviders', bundle.modelProviders[0]!.sourceId, other.id, other.name)
    const preview = target.service.preview(content)
    const item = preview.items.find((entry) => entry.category === 'modelProviders' && entry.sourceId === provider.id)
    expect(item).toMatchObject({ action: 'update', targetId: direct.id })
    const result = await target.service.import({ token: preview.token })
    expect(result.failed).toEqual([])
    expect(target.providers.list().find((entry) => entry.id === direct.id)?.name).toBe(provider.name)
    expect(target.providers.list().find((entry) => entry.id === other.id)?.name).toBe('Somewhere else')
  })

  it('refuses a file whose entries would write the same target', async () => {
    const source = harness()
    const first = await source.providers.save({
      id: null, name: 'First', preset: 'custom', apiKey: 'sk-first', agents: ['claude'],
      anthropic: { baseUrl: 'https://first.example.com', auth: 'api_key', env: {} }, openai: null,
      models, defaultModel: 'model-one', smallModel: 'model-one'
    })
    const second = await source.providers.save({
      id: null, name: 'Second', preset: 'custom', apiKey: 'sk-second', agents: ['claude'],
      anthropic: { baseUrl: 'https://second.example.com', auth: 'api_key', env: {} }, openai: null,
      models, defaultModel: 'model-one', smallModel: 'model-one'
    })
    const content = JSON.stringify(source.service.export(['modelProviders']))
    const target = harness()
    await target.providers.save({
      id: null, name: 'First here', preset: 'custom', apiKey: 'sk-local', agents: ['claude'],
      anthropic: { baseUrl: 'https://first.example.com', auth: 'api_key', env: {} }, openai: null,
      models, defaultModel: 'model-one', smallModel: 'model-one'
    }, { id: first.id })
    target.registry.set('modelProviders', second.id, first.id, 'First here')
    expect(() => target.service.preview(content)).toThrow(expect.objectContaining({ reason: 'config-transfer-target-collision' }))
  })

  it('asks before an unmapped MCP folder replaces a local server, and clears its secrets only when overwritten', async () => {
    const source = harness()
    await source.mcp.save({
      name: 'github', previousName: null, enabled: true, agents: ['claude'],
      transport: { type: 'stdio', command: 'npx', args: ['-y', 'server-github'], cwd: '/source/mcp', env: [{ key: 'GITHUB_TOKEN', value: 'source-token' }] }
    })
    const content = JSON.stringify(source.service.export(['mcpServers']))
    const target = harness()
    await target.mcp.save({
      name: 'github', previousName: null, enabled: true, agents: ['claude'],
      transport: { type: 'stdio', command: 'npx', args: ['-y', 'server-github'], cwd: null, env: [{ key: 'GITHUB_TOKEN', value: 'local-token' }] }
    })
    await target.mcp.setEnabled('github', true)
    const preview = target.service.preview(content)
    expect(preview.items[0]).toMatchObject({ action: 'conflict' })
    expect(preview.items[0]?.notes).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'transport-disabled' }),
      expect.objectContaining({ code: 'conflict', message: expect.stringContaining('1 项值') })
    ]))
    const kept = await target.service.import({ token: preview.token })
    expect(kept.skipped).toEqual([expect.objectContaining({ category: 'mcpServers', reason: 'conflict-kept' })])
    expect(target.mcp.list().find((server) => server.name === 'github')?.enabled).toBe(true)
    expect(target.mcp.resolve('github')?.transport).toEqual(expect.objectContaining({ env: { GITHUB_TOKEN: 'local-token' } }))

    const again = target.service.preview(content)
    const result = await target.service.import({ token: again.token, conflicts: [{ category: 'mcpServers', sourceId: 'github', choice: 'overwrite' }] })
    expect(result.failed).toEqual([])
    expect(target.mcp.list().find((server) => server.name === 'github')?.enabled).toBe(false)
    expect(target.mcp.resolve('github')?.transport).toEqual(expect.objectContaining({ env: {} }))
  })

  it('keeps a local MCP secret when the imported folder is mapped to where it already runs', async () => {
    const source = harness()
    await source.mcp.save({
      name: 'github', previousName: null, enabled: true, agents: ['claude'],
      transport: { type: 'stdio', command: 'npx', args: ['-y', 'server-github'], cwd: '/source/mcp', env: [{ key: 'GITHUB_TOKEN', value: 'source-token' }] }
    })
    const content = JSON.stringify(source.service.export(['mcpServers']))
    const target = harness()
    target.knownPaths.add('/target/mcp')
    await target.mcp.save({
      name: 'github', previousName: null, enabled: true, agents: ['claude'],
      transport: { type: 'stdio', command: 'npx', args: ['-y', 'server-github'], cwd: '/target/mcp', env: [{ key: 'GITHUB_TOKEN', value: 'local-token' }] }
    })
    await target.mcp.setEnabled('github', true)
    const pathMappings = [{ from: '/source/mcp', to: '/target/mcp' }]
    const preview = target.service.preview(content, { pathMappings })
    expect(preview.items[0]?.notes).not.toEqual(expect.arrayContaining([expect.objectContaining({ code: 'transport-disabled' })]))
    const result = await target.service.import({ token: preview.token, pathMappings })
    expect(result.failed).toEqual([])
    expect(target.mcp.resolve('github')?.transport).toMatchObject({ cwd: '/target/mcp', env: { GITHUB_TOKEN: 'local-token' } })
    expect(target.mcp.list().find((server) => server.name === 'github')?.enabled).toBe(true)
  })

  it('reports a server that changes only its agents as one that will start disabled', async () => {
    const source = harness()
    await source.mcp.save({
      name: 'github', previousName: null, enabled: true, agents: ['claude'],
      transport: { type: 'stdio', command: 'npx', args: ['-y', 'server-github'], cwd: null, env: [{ key: 'GITHUB_TOKEN', value: 'source-token' }] }
    })
    const content = JSON.stringify(source.service.export(['mcpServers']))
    const target = harness()
    await target.mcp.save({
      name: 'github', previousName: null, enabled: true, agents: ['codex'],
      transport: { type: 'stdio', command: 'npx', args: ['-y', 'server-github'], cwd: null, env: [{ key: 'GITHUB_TOKEN', value: 'local-token' }] }
    })
    await target.mcp.setEnabled('github', true)
    const preview = target.service.preview(content)
    expect(preview.items[0]?.notes).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'transport-disabled' })]))
    const result = await target.service.import({ token: preview.token })
    expect(result.failed).toEqual([])
    expect(target.mcp.list().find((server) => server.name === 'github')?.enabled).toBe(false)
  })

  it('keeps two teams or providers that share a name under their own ids, with references whole', async () => {
    const source = harness()
    const first = await source.providers.save({
      id: null, name: 'Gateway', preset: 'custom', apiKey: 'sk-first', agents: ['claude'],
      anthropic: { baseUrl: 'https://first.example.com', auth: 'api_key', env: {} }, openai: null,
      models, defaultModel: 'model-one', smallModel: 'model-one'
    })
    const second = await source.providers.save({
      id: null, name: 'Gateway', preset: 'custom', apiKey: 'sk-second', agents: ['claude'],
      anthropic: { baseUrl: 'https://second.example.com', auth: 'api_key', env: {} }, openai: null,
      models, defaultModel: 'model-one', smallModel: 'model-one'
    })
    const agent = source.profiles.save({ name: 'Dev', agent: 'claude', capability: 'develop', modelProvider: second.id })
    await source.team.create({
      name: 'Team', leaderId: LEAD,
      members: [
        { id: LEAD, name: 'Lead', agent: 'claude', capability: 'readOnly', role: '', modelProvider: second.id },
        { id: DEV, profileId: agent.id, name: 'Developer', agent: 'claude', capability: 'develop', role: '', modelProvider: second.id }
      ]
    })
    await source.team.create({
      name: 'Team', leaderId: LEAD,
      members: [
        { id: LEAD, name: 'Lead', agent: 'claude', capability: 'readOnly', role: '' },
        { id: DEV, profileId: agent.id, name: 'Developer', agent: 'claude', capability: 'develop', role: '' }
      ]
    })
    const bundle = source.service.export()
    expect(bundle.modelProviders.map((provider) => provider.sourceId)).toEqual([first.id, second.id])
    expect(bundle.squads).toHaveLength(2)

    const target = harness()
    const preview = target.service.preview(JSON.stringify(bundle))
    expect(preview.items.filter((item) => item.action === 'create')).toHaveLength(preview.items.length)
    const result = await target.service.import({ token: preview.token })
    expect(result.failed).toEqual([])
    expect(target.providers.list().map((provider) => provider.id).sort()).toEqual([first.id, second.id].sort())
    expect(target.squads).toHaveLength(2)
    expect(target.profiles.list()[0]?.modelProvider).toBe(second.id)
    for (const squad of target.squads) expect(squad.members.find((member) => member.id === DEV)?.profileId).toBe(agent.id)
    expect(target.squads.filter((squad) => squad.members.every((member) => member.modelProvider === second.id))).toHaveLength(1)
  })

  it('reports only request headers this home is missing, comparing their names', async () => {
    const source = harness()
    await source.providers.save({
      id: null, name: 'Gateway', preset: 'custom', apiKey: 'sk-source', agents: ['claude'],
      anthropic: { baseUrl: 'https://gateway.example.com', auth: 'api_key', env: {} }, openai: null,
      models, defaultModel: 'model-one', smallModel: 'model-one',
      headers: { 'X-Client': 'source-value', 'X-Missing': 'source-value' }
    })
    const content = JSON.stringify(source.service.export(['modelProviders']))
    const target = harness()
    await target.providers.save({
      id: null, name: 'Gateway', preset: 'custom', apiKey: 'sk-target', agents: ['claude'],
      anthropic: { baseUrl: 'https://gateway.example.com', auth: 'api_key', env: {} }, openai: null,
      models, defaultModel: 'model-one', smallModel: 'model-one',
      headers: { 'X-Client': 'local-value', 'X-Other': 'local-value' }
    }, { id: source.providers.list()[0]!.id })
    const preview = target.service.preview(content)
    const headerNotes = preview.items[0]?.notes.filter((note) => note.code === 'credential-missing' && note.message.includes('请求头'))
    expect(headerNotes).toEqual([expect.objectContaining({ message: expect.stringContaining('1 项') })])
    const result = await target.service.import({ token: preview.token })
    const importNotes = result.notes.filter((note) => note.code === 'credential-missing' && note.message.includes('请求头需要'))
    expect(importNotes).toEqual([expect.objectContaining({ message: expect.stringContaining('1 项') })])
  })

  it('warns before importing broad permissions and checks nothing on disk while previewing', () => {
    const source = harness()
    source.profiles.save({
      name: 'Privileged', agent: 'codex', capability: 'develop',
      permissions: { mode: 'bypass', unattendedDelegation: true, memory: 'direct' }
    })
    const content = JSON.stringify(source.service.export(['agents']))
    const target = harness()
    const preview = target.service.preview(content)
    const notes = preview.items[0]?.notes.filter((note) => note.code === 'permission-change')
    expect(notes).toEqual([
      expect.objectContaining({ message: expect.stringContaining('完全访问') }),
      expect.objectContaining({ message: expect.stringContaining('无人值守委派') }),
      expect.objectContaining({ message: expect.stringContaining('直接写入记忆') })
    ])
    expect(target.checkedPaths).toEqual([])
    expect(target.profiles.list()).toEqual([])
    expect(target.providers.list()).toEqual([])
    expect(target.squads).toEqual([])
  })

  it('round-trips an export larger than the old two megabyte file limit', async () => {
    const source = harness()
    for (let index = 0; index < 150; index++) {
      source.commandStore.save({ name: `cmd-${index}`, description: '', prompt: 'a'.repeat(20_000), projectPath: null })
    }
    const bundle = source.service.export(['chatCommands'])
    const content = JSON.stringify(bundle, null, 2)
    expect(Buffer.byteLength(content, 'utf8')).toBeGreaterThan(2 * 1024 * 1024)

    const target = harness()
    const preview = target.service.preview(content)
    const result = await target.service.import({ token: preview.token })
    expect(result.failed).toEqual([])
    expect(result.imported).toHaveLength(150)
    expect(target.commands).toHaveLength(150)
  })

  it('reserves encoded space for the paths actually carried by the export', () => {
    const source = harness()
    const prompt = '\u0001'.repeat(20_000)
    for (let index = 0; index < 140; index++) {
      source.commandStore.save({ name: `cmd-${index}`, description: '', prompt, projectPath: null })
    }
    for (let index = 0; index < 500; index++) {
      const projectPaths = Array.from({ length: 4 }, (_, folder) => `/项目/${index}/${folder}`)
      source.profiles.save({ name: `agent-${index}`, agent: 'codex', projectPaths })
    }

    expect(source.service.export(['chatCommands']).chatCommands).toHaveLength(140)
    expect(() => source.service.export(['agents', 'chatCommands'])).toThrow(expect.objectContaining({ reason: 'config-transfer-too-large' }))
  })
})
