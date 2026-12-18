import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AGENT_KINDS, AgentProxySettings, DEFAULT_AGENT_PROXY_SETTINGS, ChatSettings, knowledgeBaseKind } from '@antumi/protocol'
import { ChatSettingsStore } from './chat-settings'
import { Rejection } from './rejection'

const defaultConcurrency = {}
const TOOLS = { terminal: true, pullRequests: true, browser: true, profiles: false, squads: false, schedules: false, routines: false, skills: false, chatCommands: false }

describe('ChatSettingsStore', () => {
  let root: string
  let file: string
  let changes: ChatSettings[]

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-chat-settings-'))
    file = path.join(root, 'chat-settings.json')
    changes = []
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('suggests the next message and allows scheduled runs everything, and keeps what the user changed', async () => {
    const store = new ChatSettingsStore(file, (settings) => changes.push(settings))
    expect(await store.load()).toEqual({ promptSuggestions: true, titleNaming: 'first', titleModels: {}, unattendedMode: 'bypass', unattendedWidened: true, defaultPermissionMode: null, maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, claudeAutoCompactWindow: null, userBrowser: true, readHistory: true, isolatedHistory: false, isolatedHistoryByAgent: {}, userTodos: true, antumiTools: TOOLS, knowledgeBase: null, autoArchiveDays: null, worktreeCleanDays: 7, worktreeRoot: null, resetAnnouncements: true, disabledAgents: [], pullRequestAutoAccept: false, projectColors: {}, codingRulesEnabled: false, pluginDeveloperMode: false, agentBackends: {}, agentDefaultModels: {}, agentProxy: DEFAULT_AGENT_PROXY_SETTINGS })

    await store.update({ promptSuggestions: false, isolatedHistory: true })
    // A client from before asking for the careful mode gets this one; told of it, the home is owed nothing more.
    await store.update({ unattendedMode: 'acceptEdits', unattendedWidened: false })
    expect(changes).toEqual([
      { promptSuggestions: false, titleNaming: 'first', titleModels: {}, unattendedMode: 'bypass', unattendedWidened: true, defaultPermissionMode: null, maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, claudeAutoCompactWindow: null, userBrowser: true, readHistory: true, isolatedHistory: true, isolatedHistoryByAgent: { codex: true }, userTodos: true, antumiTools: TOOLS, knowledgeBase: null, autoArchiveDays: null, worktreeCleanDays: 7, worktreeRoot: null, resetAnnouncements: true, disabledAgents: [], pullRequestAutoAccept: false, projectColors: {}, codingRulesEnabled: false, pluginDeveloperMode: false, agentBackends: {}, agentDefaultModels: {}, agentProxy: DEFAULT_AGENT_PROXY_SETTINGS },
      { promptSuggestions: false, titleNaming: 'first', titleModels: {}, unattendedMode: 'bypass', unattendedWidened: false, defaultPermissionMode: null, maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, claudeAutoCompactWindow: null, userBrowser: true, readHistory: true, isolatedHistory: true, isolatedHistoryByAgent: { codex: true }, userTodos: true, antumiTools: TOOLS, knowledgeBase: null, autoArchiveDays: null, worktreeCleanDays: 7, worktreeRoot: null, resetAnnouncements: true, disabledAgents: [], pullRequestAutoAccept: false, projectColors: {}, codingRulesEnabled: false, pluginDeveloperMode: false, agentBackends: {}, agentDefaultModels: {}, agentProxy: DEFAULT_AGENT_PROXY_SETTINGS }
    ])

    const reopened = new ChatSettingsStore(file, () => {})
    expect(await reopened.load()).toEqual({ promptSuggestions: false, titleNaming: 'first', titleModels: {}, unattendedMode: 'bypass', unattendedWidened: false, defaultPermissionMode: null, maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, claudeAutoCompactWindow: null, userBrowser: true, readHistory: true, isolatedHistory: true, isolatedHistoryByAgent: { codex: true }, userTodos: true, antumiTools: TOOLS, knowledgeBase: null, autoArchiveDays: null, worktreeCleanDays: 7, worktreeRoot: null, resetAnnouncements: true, disabledAgents: [], pullRequestAutoAccept: false, projectColors: {}, codingRulesEnabled: false, pluginDeveloperMode: false, agentBackends: {}, agentDefaultModels: {}, agentProxy: DEFAULT_AGENT_PROXY_SETTINGS })
  })

  it('allows every scheduled run everything, and owes word of it once to a home that kept them careful, file or not', async () => {
    expect(await new ChatSettingsStore(file, () => {}).load(true)).toMatchObject({ unattendedMode: 'bypass', unattendedWidened: false, agentBackends: { antigravity: 'auto' } })
    // Saved at once: a later start, no longer fresh, keeps it.
    expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ unattendedMode: 'bypass', unattendedWidened: false, agentBackends: { antigravity: 'auto' } })
    rmSync(file)
    // A home from before with no file yet ran on the careful default.
    expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ unattendedMode: 'bypass', unattendedWidened: true })
    writeFileSync(file, JSON.stringify({ version: 1, unattendedMode: 'acceptEdits' }))
    const store = new ChatSettingsStore(file, () => {})
    expect(await store.load(true)).toMatchObject({ unattendedMode: 'bypass', unattendedWidened: true })
    expect(await store.update({ unattendedMode: 'acceptEdits' })).toMatchObject({ unattendedMode: 'bypass', unattendedWidened: true })
    expect(await store.update({ unattendedWidened: false })).toMatchObject({ unattendedWidened: false })
    // Only ever cleared: no client makes a home owed word again.
    expect(await store.update({ unattendedWidened: true })).toMatchObject({ unattendedWidened: false })
    expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ unattendedMode: 'bypass', unattendedWidened: false })
    writeFileSync(file, JSON.stringify({ version: 1, unattendedMode: 'bypass' }))
    expect((await new ChatSettingsStore(file, () => {}).load()).unattendedWidened).toBe(false)
  })

  it('falls back to the default for a file it cannot read', async () => {
    writeFileSync(file, '{"promptSuggestions": "nope", "unattendedMode": "yolo", "defaultPermissionMode": "everything", "projectColors": {"/a": "nope"}}')
    expect(await new ChatSettingsStore(file, () => {}).load()).toEqual({ promptSuggestions: true, titleNaming: 'first', titleModels: {}, unattendedMode: 'bypass', unattendedWidened: true, defaultPermissionMode: null, maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, claudeAutoCompactWindow: null, userBrowser: true, readHistory: true, isolatedHistory: false, isolatedHistoryByAgent: {}, userTodos: true, antumiTools: TOOLS, knowledgeBase: null, autoArchiveDays: null, worktreeCleanDays: 7, worktreeRoot: null, resetAnnouncements: true, disabledAgents: [], pullRequestAutoAccept: false, projectColors: {}, codingRulesEnabled: false, pluginDeveloperMode: false, agentBackends: {}, agentDefaultModels: {}, agentProxy: DEFAULT_AGENT_PROXY_SETTINGS })
    writeFileSync(file, 'not json')
    expect(await new ChatSettingsStore(file, () => {}).load()).toEqual({ promptSuggestions: true, titleNaming: 'first', titleModels: {}, unattendedMode: 'bypass', unattendedWidened: true, defaultPermissionMode: null, maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, claudeAutoCompactWindow: null, userBrowser: true, readHistory: true, isolatedHistory: false, isolatedHistoryByAgent: {}, userTodos: true, antumiTools: TOOLS, knowledgeBase: null, autoArchiveDays: null, worktreeCleanDays: 7, worktreeRoot: null, resetAnnouncements: true, disabledAgents: [], pullRequestAutoAccept: false, projectColors: {}, codingRulesEnabled: false, pluginDeveloperMode: false, agentBackends: {}, agentDefaultModels: {}, agentProxy: DEFAULT_AGENT_PROXY_SETTINGS })
  })

  it('migrates Codex history isolation and keeps concurrent changes for different agents', async () => {
    writeFileSync(file, JSON.stringify({ isolatedHistory: true }))
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).isolatedHistoryByAgent).toEqual({ codex: true })
    await Promise.all([
      store.update({ isolatedHistoryByAgent: { dsh: true } }),
      store.update({ isolatedHistoryByAgent: { kimi: true } })
    ])
    await store.update({ isolatedHistoryByAgent: { codex: false } })
    expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({
      isolatedHistory: false, isolatedHistoryByAgent: { codex: false, dsh: true, kimi: true }
    })
  })

  it('keeps a Claude Code compaction window and clears it', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).claudeAutoCompactWindow).toBeNull()
    await store.update({ claudeAutoCompactWindow: 200_000 })
    await store.update({ promptSuggestions: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).claudeAutoCompactWindow).toBe(200_000)
    await store.update({ claudeAutoCompactWindow: null })
    expect((await new ChatSettingsStore(file, () => {}).load()).claudeAutoCompactWindow).toBeNull()
    expect(() => ChatSettings.partial().parse({ claudeAutoCompactWindow: 99_999 })).toThrow()
    expect(ChatSettings.partial().parse({ claudeAutoCompactWindow: 100_000 })).toEqual({ claudeAutoCompactWindow: 100_000 })
  })

  it('defaults new conversation permission mode to null, persists a picked mode, and resets back to null', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).defaultPermissionMode).toBeNull()
    await store.update({ defaultPermissionMode: 'plan' })
    await store.update({ promptSuggestions: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).defaultPermissionMode).toBe('plan')
    await store.update({ defaultPermissionMode: 'bypass' })
    expect((await new ChatSettingsStore(file, () => {}).load()).defaultPermissionMode).toBe('bypass')
    await store.update({ defaultPermissionMode: null })
    expect((await new ChatSettingsStore(file, () => {}).load()).defaultPermissionMode).toBeNull()
    expect(() => ChatSettings.partial().parse({ defaultPermissionMode: 'yolo' })).toThrow()
  })

  it('persists normalized project colors, preserves them across unrelated updates, and clears removed entries', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).projectColors).toEqual({})
    await store.update({ projectColors: { '/work/antumi/': 'purple', 'C:\\work\\app\\': 'teal' } })
    await store.update({ promptSuggestions: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).projectColors).toEqual({ '/work/antumi': 'purple', 'C:/work/app': 'teal' })
    await store.update({ projectColors: { '/work/antumi': 'purple' } })
    expect((await new ChatSettingsStore(file, () => {}).load()).projectColors).toEqual({ '/work/antumi': 'purple' })
    await store.update({ projectColors: {} })
    expect((await new ChatSettingsStore(file, () => {}).load()).projectColors).toEqual({})
  })

  it('sends settings a client released before later agents can read', async () => {
    // agentConcurrency as 0.22.5-beta.1 parses it: a strict record of the agents it knew.
    const released = z.object({ agentConcurrency: z.partialRecord(z.enum(['claude', 'codex', 'cursor', 'opencode', 'pi', 'dsh', 'antigravity', 'zcode', 'kimi', 'gemini', 'codebuddy', 'codearts', 'trae', 'omp', 'hermes', 'workbuddy', 'mcode']), z.number().int().min(1).max(50)).optional() })
    // A file the earlier core wrote, with every agent's limit, the new ones among them.
    writeFileSync(file, JSON.stringify({ version: 1, agentConcurrency: Object.fromEntries(AGENT_KINDS.map((kind) => [kind, 6])) }))
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).agentConcurrency).toEqual({})
    expect(released.safeParse(store.current()).success).toBe(true)
    await store.update({ agentConcurrency: { claude: 2 } })
    expect(released.safeParse(store.current()).success).toBe(true)
    expect(released.parse(store.current()).agentConcurrency).toEqual({ claude: 2 })
  })

  it('keeps per-agent limits when another agent changes, and rejects invalid limits', async () => {
    const store = new ChatSettingsStore(file, () => {})
    await store.load()
    await store.update({ agentConcurrency: { claude: 2 } })
    expect(store.current().agentConcurrency).toEqual({ claude: 2 })
    // Only what differs from the default is kept: the rest read as the default.
    await store.update({ agentConcurrency: { codex: 3 } })
    expect(store.current().agentConcurrency).toEqual({ claude: 2, codex: 3 })
    await store.update({ agentConcurrency: { claude: 6 } })
    expect(store.current().agentConcurrency).toEqual({ codex: 3 })
    expect((await new ChatSettingsStore(file, () => {}).load()).agentConcurrency).toEqual({ codex: 3 })
    await store.update({ maxConcurrentAgents: 3 })
    expect(store.current().maxConcurrentAgents).toBe(3)
    expect(() => ChatSettings.parse({ promptSuggestions: true, maxConcurrentAgents: 0 })).toThrow()
  })

  it('archives nothing on its own until the user picks a number of days, and turns it off again', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).autoArchiveDays).toBeNull()
    await store.update({ autoArchiveDays: 30 })
    await store.update({ promptSuggestions: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).autoArchiveDays).toBe(30)
    await store.update({ autoArchiveDays: null })
    expect(store.current().autoArchiveDays).toBeNull()
    expect(() => ChatSettings.parse({ promptSuggestions: true, autoArchiveDays: 0 })).toThrow()
  })

  it('cleans idle worktrees after a week until the user picks another span or turns it off', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).worktreeCleanDays).toBe(7)
    await store.update({ worktreeCleanDays: 1 })
    await store.update({ promptSuggestions: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).worktreeCleanDays).toBe(1)
    await store.update({ worktreeCleanDays: null })
    expect((await new ChatSettingsStore(file, () => {}).load()).worktreeCleanDays).toBeNull()
  })

  it('keeps a worktree root only once it is checked, and goes back to the default', async () => {
    const checked: string[] = []
    const store = new ChatSettingsStore(file, () => {}, async (picked) => {
      checked.push(picked)
      if (picked === '/bad') throw new Rejection('worktree-root-in-git', '/bad')
      return picked === '/default' ? null : picked
    })
    expect((await store.load()).worktreeRoot).toBeNull()
    await store.update({ worktreeRoot: '/data/worktrees' })
    await store.update({ promptSuggestions: false })
    expect(checked).toEqual(['/data/worktrees'])
    expect((await new ChatSettingsStore(file, () => {}).load()).worktreeRoot).toBe('/data/worktrees')
    await expect(store.update({ worktreeRoot: '/bad' })).rejects.toMatchObject({ reason: 'worktree-root-in-git' })
    expect(store.current().worktreeRoot).toBe('/data/worktrees')
    expect((await store.update({ worktreeRoot: '/default' })).worktreeRoot).toBeNull()
    await store.update({ worktreeRoot: '/data/worktrees' })
    expect((await store.update({ worktreeRoot: null })).worktreeRoot).toBeNull()
    // A core that checks nothing takes no pick; a hand-edited relative one reads as the default.
    await expect(new ChatSettingsStore(file, () => {}).update({ worktreeRoot: '/data' })).rejects.toMatchObject({ reason: 'worktree-root-unsupported' })
    writeFileSync(file, JSON.stringify({ version: 1, worktreeRoot: 'relative/dir' }))
    expect((await new ChatSettingsStore(file, () => {}).load()).worktreeRoot).toBeNull()
  })

  it('lets an agent drive the user\'s own browser until the user turns it off', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).userBrowser).toBe(true)
    await store.update({ userBrowser: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).userBrowser).toBe(false)
  })

  it('lets agents read the user\'s history until the user turns it off', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).readHistory).toBe(true)
    await store.update({ readHistory: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).readHistory).toBe(false)
  })

  it('has agents note down to-dos until the user turns it off', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).userTodos).toBe(true)
    await store.update({ userTodos: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).userTodos).toBe(false)
  })

  it('gives agents every group of Antumi tools but managing Antumi, and keeps each group the user switches', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).antumiTools).toEqual(TOOLS)
    await store.update({ antumiTools: { routines: true } })
    await store.update({ antumiTools: { browser: false } })
    expect((await new ChatSettingsStore(file, () => {}).load()).antumiTools).toEqual({ ...TOOLS, routines: true, browser: false })
  })

  it('falls back on the default of each group when the file holds something else for it', async () => {
    writeFileSync(file, JSON.stringify({ version: 1, antumiTools: { terminal: false, browser: 'no', someday: true } }))
    expect((await new ChatSettingsStore(file, () => {}).load()).antumiTools).toEqual({ ...TOOLS, terminal: false })
    writeFileSync(file, JSON.stringify({ version: 1, antumiTools: 'all' }))
    expect((await new ChatSettingsStore(file, () => {}).load()).antumiTools).toEqual(TOOLS)
  })

  it('keeps no wire log until the user turns it on', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).wireLog).toBe(false)
    await store.update({ wireLog: true })
    expect((await new ChatSettingsStore(file, () => {}).load()).wireLog).toBe(true)
  })

  it('keeps the plugin developer switch off by default and persists it', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).pluginDeveloperMode).toBe(false)
    await store.update({ pluginDeveloperMode: true })
    expect((await new ChatSettingsStore(file, () => {}).load()).pluginDeveloperMode).toBe(true)
  })

  it('keeps unified coding rules off by default and persists toggles', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).codingRulesEnabled).toBe(false)
    await store.update({ codingRulesEnabled: true })
    expect((await new ChatSettingsStore(file, () => {}).load()).codingRulesEnabled).toBe(true)
    writeFileSync(file, JSON.stringify({ codingRulesEnabled: 'invalid', promptSuggestions: false }))
    expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ codingRulesEnabled: false, promptSuggestions: false })
  })

  it('defaults title naming to the first turn and persists the mode and lightweight models', async () => {
    const store = new ChatSettingsStore(file, (settings) => changes.push(settings))
    expect((await store.load()).titleNaming).toBe('first')
    for (const titleNaming of ['first', 'latest', 'off'] as const) {
      await store.update({ titleNaming, titleModels: { claude: 'haiku' } })
      expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ titleNaming, titleModels: { claude: 'haiku' } })
    }
    await store.update({ promptSuggestions: false })
    expect(store.current().titleModels).toEqual({ claude: 'haiku' })
    await store.update({ titleModels: {} })
    expect(store.current().titleModels).toEqual({})
    expect(() => ChatSettings.partial().parse({ titleNaming: 'sometimes' })).toThrow()
    writeFileSync(file, JSON.stringify({ titleNaming: 'invalid', promptSuggestions: false }))
    expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ titleNaming: 'first', promptSuggestions: false })
  })

  it('persists proxy settings privately and defaults legacy or invalid values', async () => {
    writeFileSync(file, JSON.stringify({ promptSuggestions: false }))
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).agentProxy).toEqual(DEFAULT_AGENT_PROXY_SETTINGS)
    const agentProxy = AgentProxySettings.parse({ mode: 'manual', manual: { url: 'http://user:secret@localhost:7897' }, agents: { codex: 'noProxy' } })
    await store.update({ agentProxy })
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    expect((await new ChatSettingsStore(file, () => {}).load()).agentProxy).toEqual(agentProxy)
    await expect(store.update({ agentProxy: { ...agentProxy, manual: { ...agentProxy.manual, url: 'ftp://host:80' } } })).rejects.toMatchObject({ reason: 'unsupported-protocol' })
    await expect(store.update({ agentProxy: { ...agentProxy, manual: { ...agentProxy.manual, url: 'bad' } } })).rejects.toMatchObject({ reason: 'invalid-proxy-url' })
    expect(store.current().agentProxy).toEqual(agentProxy)
    writeFileSync(file, JSON.stringify({ agentProxy: { mode: 'manual', manual: { url: 'bad' } }, promptSuggestions: false }))
    expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ agentProxy: DEFAULT_AGENT_PROXY_SETTINGS, promptSuggestions: false })
  })

  it('saves mode and manual-field switches despite dormant invalid URLs', async () => {
    const store = new ChatSettingsStore(file, () => {})
    await store.load()
    for (const agentProxy of [
      AgentProxySettings.parse({ mode: 'none', manual: { url: 'bad', httpProxy: 'ftp://host:21' } }),
      AgentProxySettings.parse({ mode: 'system', manual: { url: 'bad', allProxy: 'ftp://host:21' } }),
      AgentProxySettings.parse({ mode: 'manual', manual: { url: 'http://valid:80', httpProxy: 'bad', allProxy: 'ftp://host:21' } }),
      AgentProxySettings.parse({ mode: 'manual', manual: { advanced: true, url: 'bad', httpProxy: 'http://valid:80' } })
    ]) {
      await store.update({ agentProxy })
      expect((await new ChatSettingsStore(file, () => {}).load()).agentProxy).toEqual(agentProxy)
    }
  })

  it('loads the existing knowledge base as Obsidian', async () => {
    writeFileSync(file, JSON.stringify({ knowledgeBase: { path: '/notes/vault', write: true } }))
    const settings = await new ChatSettingsStore(file, () => {}).load()
    expect(settings.knowledgeBase).toEqual({ path: '/notes/vault', write: true })
    expect(knowledgeBaseKind(settings.knowledgeBase!)).toBe('obsidian')
  })

  it.each(['markdown', 'obsidian'] as const)('persists %s mode and keeps it for an older client changing write access', async (kind) => {
    const store = new ChatSettingsStore(file, () => {})
    await store.load()
    await store.update({ knowledgeBase: { path: '/notes', write: true, kind } })
    expect((await new ChatSettingsStore(file, () => {}).load()).knowledgeBase).toEqual({ path: '/notes', write: true, kind })
    await store.update({ knowledgeBase: { path: '/notes', write: false } })
    expect(store.current().knowledgeBase).toEqual({ path: '/notes', write: false, kind })
    expect((await new ChatSettingsStore(file, () => {}).load()).knowledgeBase).toEqual({ path: '/notes', write: false, kind })
    await store.update({ knowledgeBase: { path: '/other', write: true } })
    expect(knowledgeBaseKind(store.current().knowledgeBase!)).toBe('obsidian')
    await store.update({ knowledgeBase: null, autoArchiveDays: null, resetAnnouncements: true })
    expect((await new ChatSettingsStore(file, () => {}).load()).knowledgeBase).toBeNull()
  })

  it('switches formats without losing the folder or read-only choice', async () => {
    const store = new ChatSettingsStore(file, () => {})
    await store.load()
    await store.update({ knowledgeBase: { path: '/notes', write: false, kind: 'obsidian' } })
    await store.update({ knowledgeBase: { ...store.current().knowledgeBase!, kind: 'markdown' } })
    expect(store.current().knowledgeBase).toEqual({ path: '/notes', write: false, kind: 'markdown' })
    await store.update({ userBrowser: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).knowledgeBase).toEqual({ path: '/notes', write: false, kind: 'markdown' })
  })

  it('persists per-agent default models, preserves other agents on patch, and clears one with null', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).agentDefaultModels).toEqual({})
    await store.update({ agentDefaultModels: { codex: { model: 'gpt-6.3-astra', effort: 'high' } } })
    await store.update({ agentDefaultModels: { claude: { model: 'opus' } } })
    expect((await new ChatSettingsStore(file, () => {}).load()).agentDefaultModels).toEqual({
      codex: { model: 'gpt-6.3-astra', effort: 'high' },
      claude: { model: 'opus' }
    })
    await store.update({ agentDefaultModels: { codex: null } })
    expect((await new ChatSettingsStore(file, () => {}).load()).agentDefaultModels).toEqual({
      claude: { model: 'opus' }
    })
  })

  it('keeps known agentDefaultModels and preserves unknown agent entries across disk read/write round-trips', async () => {
    const rawUnknown = { model: 'future-1', effort: 'ultra', futureOption: true }
    writeFileSync(file, JSON.stringify({
      version: 1,
      promptSuggestions: true,
      agentDefaultModels: {
        claude: { model: 'opus', effort: 'max' },
        codex: { model: '' },
        'agent-from-later': rawUnknown,
        __proto__: { model: 'ignored' }
      }
    }))
    const store = new ChatSettingsStore(file, (settings) => changes.push(settings))
    const loaded = await store.load()
    // Valid known entry survives both unknown agent key and another corrupted known entry.
    expect(loaded.agentDefaultModels).toEqual({ claude: { model: 'opus', effort: 'max' } })

    // Unrelated update must not strip unknown agent entries from disk while keeping runtime/broadcast known-only.
    await store.update({ promptSuggestions: false })
    expect(store.current().agentDefaultModels).toEqual({ claude: { model: 'opus', effort: 'max' } })
    expect(changes.at(-1)?.agentDefaultModels).toEqual({ claude: { model: 'opus', effort: 'max' } })
    expect(JSON.parse(readFileSync(file, 'utf8')).agentDefaultModels).toEqual({
      claude: { model: 'opus', effort: 'max' },
      'agent-from-later': rawUnknown
    })

    // Updating another known agent and clearing claude still preserves the unknown agent entry on disk.
    await store.update({ agentDefaultModels: { codex: { model: 'gpt-6.3-astra', effort: 'high' } } })
    await store.update({ agentDefaultModels: { claude: null, codex: null } })
    expect(store.current().agentDefaultModels).toEqual({})
    expect(JSON.parse(readFileSync(file, 'utf8')).agentDefaultModels).toEqual({
      'agent-from-later': rawUnknown
    })

    // Reloading into a fresh store and saving again still preserves the unknown entry verbatim.
    const reopened = new ChatSettingsStore(file, () => {})
    expect((await reopened.load()).agentDefaultModels).toEqual({})
    await reopened.update({ userBrowser: false })
    expect(JSON.parse(readFileSync(file, 'utf8')).agentDefaultModels).toEqual({
      'agent-from-later': rawUnknown
    })
  })
})
