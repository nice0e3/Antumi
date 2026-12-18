import { randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import {
  AgentProfileFields,
  ChatCommandFields,
  ConfigTransferBundle,
  CONFIG_TRANSFER_KIND,
  CONFIG_TRANSFER_PATH_LENGTH,
  CONFIG_TRANSFER_PATH_LIMIT,
  CONFIG_TRANSFER_SCHEMA_VERSION,
  RPC_MAX_FRAME_BYTES,
  DiscussionPresetFields,
  SquadFields,
  agentMode,
  compareVersions,
  configTransferCommandKey,
  configTransferNameKey,
  delegatesUnattended,
  savesMemoryDirectly,
  unsafeConfigTransferPath,
  type AgentProfile,
  type ConfigTransferAction,
  type ConfigTransferAgent,
  type ConfigTransferAgentFields,
  type ConfigTransferCategory,
  type ConfigTransferChatCommand,
  type ConfigTransferDiscussionPreset,
  type ConfigTransferImportResult,
  type ConfigTransferMcpServer,
  type ConfigTransferModelProvider,
  type ConfigTransferNote,
  type ConfigTransferPathMapping,
  type ConfigTransferPreview,
  type ConfigTransferPreviewItem,
  type ConfigTransferSquad,
  type DiscussionPreset,
  type McpServer,
  type ModelProvider,
  type ModelProviderInput,
  type SavedChatCommand,
  type Squad
} from '@antumi/protocol'
import { writePrivateJson } from '@antumi/protocol/node'
import type { AgentProfileService } from './agent-profile-service'
import type { ChatCommandStore } from './chat-commands'
import type { DiscussionPresetService } from './discussion-preset-service'
import type { McpServerStore } from './mcp-servers'
import type { ModelProviderStore } from './model-providers'
import { Rejection } from './rejection'
import type { SquadService } from './squad-service'

type Bundle = z.infer<typeof ConfigTransferBundle>
type AgentFields = z.input<typeof AgentProfileFields>
type SquadFieldValues = z.input<typeof SquadFields>
type PresetFieldValues = z.input<typeof DiscussionPresetFields>
type CommandFieldValues = z.input<typeof ChatCommandFields>
type ImportRequest = {
  token: string
  conflicts?: Array<{ category: ConfigTransferCategory; sourceId: string; choice: 'keep' | 'overwrite' }>
  pathMappings?: ConfigTransferPathMapping[]
}

const TTL = 10 * 60_000
const PENDING_LIMIT = 5

// Which source entry became which target one, kept across imports. A same-id import needs nothing
// here: the id is found directly. It is written only where the user overwrites a same-named entry
// that has another id, so a later import updates that entry instead of asking again.
const Entry = z.object({ category: z.string(), targetId: z.string(), name: z.string() })
const ImportFile = z.object({ version: z.literal(1), entries: z.record(z.string(), Entry) })
type Entry = z.infer<typeof Entry>

const entryKey = (category: string, sourceId: string) => `${category}:${sourceId}`
const sameName = (left: string, right: string) => configTransferNameKey(left) === configTransferNameKey(right)

export class ConfigImportStore {
  private entries: Record<string, Entry> = {}
  constructor(private readonly file: string) {
    try {
      const parsed = ImportFile.safeParse(JSON.parse(readFileSync(this.file, 'utf8')))
      this.entries = parsed.success ? parsed.data.entries : {}
    } catch {
      this.entries = {}
    }
  }
  get(category: string, sourceId: string): Entry | null {
    return this.entries[entryKey(category, sourceId)] ?? null
  }
  set(category: string, sourceId: string, targetId: string, name: string): void {
    this.entries[entryKey(category, sourceId)] = { category, targetId, name }
  }
  snapshot(): string {
    return JSON.stringify(this.entries)
  }
  async flush(): Promise<void> {
    await writePrivateJson(this.file, { version: 1, entries: this.entries })
  }
}

export type ConfigTransferDeps = {
  profiles: Pick<AgentProfileService, 'list' | 'save' | 'saved' | 'groups' | 'saveGroup'>
  squads: Pick<SquadService, 'list' | 'create' | 'update'>
  presets: Pick<DiscussionPresetService, 'list' | 'save'>
  chatCommands: Pick<ChatCommandStore, 'list' | 'save'>
  providers: Pick<ModelProviderStore, 'list' | 'save'>
  mcp: Pick<McpServerStore, 'list' | 'importServer' | 'planImport'>
  registry: ConfigImportStore
  version?: string
  platform?: string
  now?: () => number
  // Only a folder the user picked here is ever checked on disk; a path named by the file never is.
  isDirectory?: (path: string) => boolean
}

type Match<T> = { action: ConfigTransferAction; target: T | null; targetId: string | null }
type Matches = {
  providers: Map<string, Match<ModelProvider>>
  agents: Map<string, Match<AgentProfile>>
  squads: Map<string, Match<Squad>>
  presets: Map<string, Match<DiscussionPreset>>
  mcp: Map<string, Match<McpServer>>
}
type Pending = { at: number; bundle: Bundle; signature: string; mappings: ReadonlyMap<string, string> }
type LocalIds = { agents: Set<string>; squads: Set<string>; presets: Set<string>; providers: Set<string>; mcp: Set<string> }

// One chat command's fate under a set of folder mappings. The preview and the import both read this
// one plan, so a mapping cannot make the confirmation decide differently from what was shown.
type CommandPlan = {
  action: ConfigTransferAction
  target: SavedChatCommand | null
  path: string | null
  usable: boolean
  keptPath: boolean
  collision: boolean
}

// The server an import would write. Preview and import both read this one plan, so a folder that
// was not mapped reports, and leaves, the same disabled server.
// moved: this home has a server of that name that runs elsewhere. Taking the file's would drop the
// values saved here for it, so it is the user's to settle, as a same name under another id is.
type McpPlan = { transport: ConfigTransferMcpServer['transport']; incomplete: boolean; enabled: boolean; moved: boolean }

const failure = (error: unknown) => error instanceof Rejection ? error.reason : 'unexpected'
const emptyMatch = <T>(): Match<T> => ({ action: 'create', target: null, targetId: null })

// Carries settings between two Antumi homes. Export writes the settings as they read, keeping
// credential values on this machine; preview compares the file with this home without writing,
// running a command or opening an address; import writes them under the ids the file names, so
// references between entries stay whole and a later import updates instead of adding copies.
export class ConfigTransferService {
  private readonly pending = new Map<string, Pending>()
  private importing = false
  constructor(private readonly deps: ConfigTransferDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  // Only a folder the user picked on this computer is checked. A folder named by the file is
  // untrusted and is never looked up: a share, a device path or a link could reach anywhere.
  private isDirectory(path: string): boolean {
    const check = this.deps.isDirectory
    if (check) return check(path)
    try {
      return statSync(path).isDirectory()
    } catch {
      return false
    }
  }

  private prune(): void {
    for (const [token, pending] of this.pending) if (this.now() - pending.at > TTL) this.pending.delete(token)
    while (this.pending.size >= PENDING_LIMIT) this.pending.delete(this.pending.keys().next().value ?? '')
  }

  private signature(): string {
    return JSON.stringify({
      registry: this.deps.registry.snapshot(),
      agents: this.deps.profiles.list().map((profile) => [profile.id, profile.updatedAt]),
      squads: this.deps.squads.list().map((squad) => [squad.id, squad.updatedAt]),
      presets: this.deps.presets.list().map((preset) => [preset.id, preset.updatedAt]),
      chatCommands: this.deps.chatCommands.list().map((command) => [command.id, command.createdAt, command.name, command.prompt, command.projectPath, command.pinnedAt ?? null]),
      providers: this.deps.providers.list().map((provider) => [provider.id, provider.revision, provider.updatedAt]),
      mcpServers: this.deps.mcp.list().map((server) => [server.name, server.updatedAt])
    })
  }

  // The folders this home already has saved, told from its own stores alone. A path a file names is
  // compared with these, never looked up.
  private projectPaths(): Set<string> {
    const paths = new Set<string>()
    for (const command of this.deps.chatCommands.list()) if (command.projectPath) paths.add(command.projectPath)
    for (const profile of this.deps.profiles.list()) for (const path of profile.projectPaths ?? []) paths.add(path)
    return paths
  }

  private sourcePaths(bundle: Bundle): Set<string> {
    return new Set([
      ...bundle.agents.flatMap((agent) => agent.fields.projectPaths ?? []),
      ...bundle.chatCommands.flatMap((command) => command.fields.projectPath ? [command.fields.projectPath] : []),
      ...bundle.mcpServers.flatMap((server) => server.transport.type === 'stdio' && server.transport.cwd ? [server.transport.cwd] : [])
    ])
  }

  private pathMappings(bundle: Bundle, entries: readonly ConfigTransferPathMapping[] = []): Map<string, string> {
    const paths = this.sourcePaths(bundle)
    const mappings = new Map<string, string>()
    for (const { from, to } of entries) {
      if (!paths.has(from)) continue
      if (unsafeConfigTransferPath(to) || !isAbsolute(to)) {
        throw new Rejection('config-transfer-path-invalid', '请选择这台电脑上的绝对目录')
      }
      const previous = mappings.get(from)
      if (previous !== undefined && previous !== to) {
        throw new Rejection('config-transfer-path-conflict', '同一个来源目录只能选择一个目标目录')
      }
      mappings.set(from, to)
    }
    return mappings
  }

  export(categories?: readonly ConfigTransferCategory[]): Bundle {
    const wanted = new Set(categories ?? ['agents', 'squads', 'discussionPresets', 'chatCommands', 'modelProviders', 'mcpServers'])
    const notes: ConfigTransferNote[] = []
    const groups = new Map(this.deps.profiles.groups().map((group) => [group.id, group.name]))
    const agents = wanted.has('agents') ? this.deps.profiles.list().filter((profile) => profile.archivedAt === null).map((profile): ConfigTransferAgent => {
      if (profile.skills?.length) notes.push({ code: 'unsupported', message: '智能体的技能引用指本机安装的技能，不会随文件迁移；导入后请在这台电脑上重新选择。' })
      return {
        sourceId: profile.id,
        groupName: profile.groupId ? groups.get(profile.groupId) ?? null : null,
        fields: agentExportFields(profile)
      }
    }) : []
    const squads = wanted.has('squads') ? this.deps.squads.list().filter((squad) => squad.archivedAt === null).map((squad): ConfigTransferSquad => ({ sourceId: squad.id, fields: squadExportFields(squad) })) : []
    const discussionPresets = wanted.has('discussionPresets') ? this.deps.presets.list().map((preset): ConfigTransferDiscussionPreset => ({ sourceId: preset.id, fields: DiscussionPresetFields.parse(preset) })) : []
    const chatCommands = wanted.has('chatCommands') ? this.deps.chatCommands.list().map((command): ConfigTransferChatCommand => ({ sourceId: command.id, fields: ChatCommandFields.parse(command) })) : []
    const modelProviders = wanted.has('modelProviders') ? this.deps.providers.list().map((provider): ConfigTransferModelProvider => {
      const headers = Object.keys(provider.headers ?? {})
      if (headers.length) notes.push({ code: 'credential-missing', message: `服务商的 ${headers.length} 项请求头只带走名称，值留在本机，导入后请重新填写。` })
      return {
        sourceId: provider.id,
        name: provider.name,
        preset: provider.preset,
        anthropic: provider.anthropic,
        openai: provider.openai,
        gemini: provider.gemini,
        models: provider.models,
        defaultModel: provider.defaultModel,
        smallModel: provider.smallModel,
        agents: provider.agents,
        headers,
        smallJobs: provider.smallJobs,
        newApiThreshold: provider.newApiThreshold
      }
    }) : []
    const mcpServers = wanted.has('mcpServers') ? this.deps.mcp.list().map((server): ConfigTransferMcpServer => {
      const keys = server.transport.type === 'stdio' ? server.transport.envKeys : server.transport.headerKeys
      if (keys.length) notes.push({ code: 'credential-missing', message: `MCP 服务器「${server.name}」的 ${keys.length} 项环境变量或请求头的值不会写入文件，导入后请重新填写。` })
      return serverExportFields(server)
    }) : []
    const bundle = ConfigTransferBundle.parse({
      schemaVersion: CONFIG_TRANSFER_SCHEMA_VERSION,
      kind: CONFIG_TRANSFER_KIND,
      createdAt: this.now(),
      source: { ...(this.deps.version ? { appVersion: this.deps.version } : {}), ...(this.deps.platform ? { platform: this.deps.platform } : {}) },
      agents, squads, discussionPresets, chatCommands, modelProviders, mcpServers, notes: notes.slice(0, 500)
    })
    const content = JSON.stringify(bundle, null, 2)
    const frame = JSON.stringify({ jsonrpc: '2.0', id: Number.MAX_SAFE_INTEGER, method: 'config.previewImport', params: { content } })
    // Source paths already exist in the bundle. Each target can take up to six bytes per UTF-16
    // code unit when JSON escapes it. Include the mapping property and array separators.
    const mappingSizes = [...this.sourcePaths(bundle)].map((from) => Buffer.byteLength(JSON.stringify({ from, to: '' })) + 1)
    const mappingBytes = mappingSizes.length === 0 ? 0 : Buffer.byteLength(',"pathMappings":[]') + mappingSizes
      .sort((left, right) => right - left)
      .slice(0, CONFIG_TRANSFER_PATH_LIMIT)
      .reduce((bytes, size) => bytes + size + 6 * CONFIG_TRANSFER_PATH_LENGTH, 0)
    if (Buffer.byteLength(frame) + mappingBytes > RPC_MAX_FRAME_BYTES) {
      throw new Rejection('config-transfer-too-large', '导出的配置过大，导入时无法装进单个请求，请少选几个类别或精简条目后再试')
    }
    return bundle
  }

  preview(content: string, options: { pathMappings?: ConfigTransferPathMapping[] } = {}): ConfigTransferPreview {
    let raw: unknown
    try {
      raw = JSON.parse(content)
    } catch {
      throw new Rejection('config-transfer-invalid', '这不是有效的 Antumi 配置文件')
    }
    const parsedVersion = z.object({ schemaVersion: z.number() }).safeParse(raw)
    if (parsedVersion.success && parsedVersion.data.schemaVersion !== CONFIG_TRANSFER_SCHEMA_VERSION) throw new Rejection('config-transfer-version', '这个配置文件来自不同的 Antumi 版本，无法导入')
    const parsed = ConfigTransferBundle.safeParse(raw)
    if (!parsed.success) {
      // Said by category only: an issue path names a field, never a value from the file.
      const duplicate = parsed.error.issues.some((issue) => issue.code === 'custom' && issue.params?.reason === 'config-transfer-duplicate')
      if (duplicate) throw new Rejection('config-transfer-duplicate', '配置文件里同一类别有重复的条目，无法导入')
      // A newer app may write a value this one does not know yet, such as a new agent.
      const from = z.object({ source: z.object({ appVersion: z.string() }) }).safeParse(raw)
      if (from.success && this.deps.version && compareVersions(from.data.source.appVersion, this.deps.version) > 0) {
        throw new Rejection('config-transfer-newer', `这个配置文件来自更新的 Antumi ${from.data.source.appVersion}，请先把这台电脑上的 Antumi 升级到这个版本或更新`)
      }
      throw new Rejection('config-transfer-invalid', '配置文件内容不完整或已损坏')
    }
    const bundle = parsed.data
    const mappings = this.pathMappings(bundle, options.pathMappings)
    const matches = this.resolveMatches(bundle)
    const commands = this.planCommands(bundle, mappings)
    const mcpPlans = this.planMcpServers(bundle, matches, mappings)
    const items: ConfigTransferPreviewItem[] = []
    for (const category of ['modelProviders', 'mcpServers', 'agents', 'squads', 'discussionPresets', 'chatCommands'] as const) {
      if (category === 'chatCommands') {
        for (const command of bundle.chatCommands) {
          const plan = commands.get(command.sourceId)
          if (!plan) continue
          items.push({
            category,
            sourceId: command.sourceId,
            name: command.fields.name,
            action: plan.collision ? 'conflict' : plan.action,
            targetId: plan.target?.id ?? null,
            ...(!plan.collision && !plan.usable ? { skipReason: 'path-missing' as const } : {}),
            notes: [
              ...(plan.collision ? [{ code: 'path-conflict' as const, message: '多个命令会写入相同条目或占用同一项目内的名称，请调整路径映射或在本机处理重名。' }] : []),
              ...(!plan.usable
                ? [{ code: 'path-missing' as const, message: '项目目录没有映射时会跳过这条命令。' }]
                : plan.keptPath ? [{ code: 'path-missing' as const, message: '项目目录没有映射，会沿用这台电脑上已有的项目目录。' }] : [])
            ]
          })
        }
        continue
      }
      for (const item of this.itemsOf(bundle, category)) {
        const match = this.matchOf(matches, category, item.sourceId)
        items.push({
          category,
          sourceId: item.sourceId,
          name: item.name,
          action: match.action,
          targetId: match.targetId,
          notes: this.itemNotes(category, bundle, item.sourceId, match, mcpPlans.get(item.sourceId) ?? null)
        })
      }
    }
    const paths = this.pathsOf(bundle, matches)
    this.prune()
    const token = randomUUID()
    this.pending.set(token, { at: this.now(), bundle, signature: this.signature(), mappings })
    return {
      token, schemaVersion: bundle.schemaVersion, createdAt: bundle.createdAt, source: bundle.source, items, paths,
      // A file's own notes are free text; only what this home derives from its structure is shown.
      notes: this.staticNotes(bundle)
    }
  }

  async import(request: ImportRequest): Promise<ConfigTransferImportResult> {
    if (this.importing) throw new Rejection('config-transfer-preview-stale', '正在导入另一份配置，请稍后更新预览')
    this.importing = true
    try {
      return await this.apply(request)
    } finally {
      this.importing = false
    }
  }

  private async apply(request: ImportRequest): Promise<ConfigTransferImportResult> {
    const pending = this.pending.get(request.token)
    if (!pending) throw new Rejection('config-transfer-preview-gone', '预览已过期，请重新选择配置文件')
    if (this.now() - pending.at > TTL) { this.pending.delete(request.token); throw new Rejection('config-transfer-preview-gone', '预览已过期，请重新选择配置文件') }
    if (pending.signature !== this.signature()) { this.pending.delete(request.token); throw new Rejection('config-transfer-preview-stale', '本机配置在预览后改过了，请重新预览再导入') }
    const bundle = pending.bundle
    const mappings = this.pathMappings(bundle, request.pathMappings)
    if (mappings.size !== pending.mappings.size || [...mappings].some(([from, to]) => pending.mappings.get(from) !== to)) {
      throw new Rejection('config-transfer-preview-stale', '目录映射在预览后改过了，请重新预览再导入')
    }
    const matches = this.resolveMatches(bundle)
    const commands = this.planCommands(bundle, mappings)
    if ([...commands.values()].some((plan) => plan.collision)) throw new Rejection('config-transfer-path-conflict', '聊天命令映射后有冲突，请调整路径映射或在本机处理重名')
    // Only destinations explicitly selected on this machine reach the filesystem.
    for (const to of new Set(mappings.values())) {
      if (!this.isDirectory(to)) throw new Rejection('config-transfer-path-invalid', '所选目录不是这台电脑上的本地文件夹，请重新选择')
    }
    const mcpPlans = this.planMcpServers(bundle, matches, mappings)
    this.pending.delete(request.token)
    const choices = new Map((request.conflicts ?? []).map((entry) => [entryKey(entry.category, entry.sourceId), entry.choice]))
    const result: ConfigTransferImportResult = { imported: [], skipped: [], failed: [], notes: this.staticNotes(bundle) }
    const note = (code: ConfigTransferNote['code'], message: string) => { if (result.notes.length < 500) result.notes.push({ code, message }) }
    const localPaths = this.projectPaths()
    const local = this.localIds()
    // A folder is taken only from the user's mapping or from this home's own saved configuration.
    // The file's path is never looked up.
    const move = (path: string): string | null => mappings.get(path) ?? (localPaths.has(path) ? path : null)
    const providerTargets = new Map<string, string>()
    const agentTargets = new Map<string, string>()
    const squadTargets = new Map<string, string>()
    const mcpNames = new Set(this.deps.mcp.list().map((server) => server.name))
    const importedAgents: Array<{ source: ConfigTransferAgent; targetId: string; fields: AgentFields }> = []
    const kept = (category: ConfigTransferCategory, sourceId: string, name: string, match: Match<unknown>) => {
      if (match.targetId) this.deps.registry.set(category, sourceId, match.targetId, name)
    }

    for (const provider of bundle.modelProviders) {
      const match = matches.providers.get(provider.sourceId) ?? emptyMatch<ModelProvider>()
      const choice = choices.get(entryKey('modelProviders', provider.sourceId))
      if (match.action === 'conflict' && choice !== 'overwrite') {
        result.skipped.push({ category: 'modelProviders', sourceId: provider.sourceId, name: provider.name, reason: 'conflict-kept' })
        if (match.targetId) providerTargets.set(provider.sourceId, match.targetId)
        continue
      }
      try {
        const previous = match.target
        const sameAddress = previous !== null && addressesOf(previous) === addressesOf(provider)
        const saved = await this.deps.providers.save(providerInput(provider, previous?.id ?? null, sameAddress ? previous : null), { allowMissingKey: true, id: provider.sourceId })
        providerTargets.set(provider.sourceId, saved.id)
        if (match.action === 'conflict') kept('modelProviders', provider.sourceId, provider.name, match)
        result.imported.push({ category: 'modelProviders', sourceId: provider.sourceId, targetId: saved.id, action: previous ? 'updated' : 'created' })
        if (!saved.hasKey) note('credential-missing', '服务商需要在这台电脑上重新填写 API Key。')
        else if (previous && !sameAddress) note('credential-missing', '服务商的地址变了，需要重新填写 API Key。')
        else if (previous) note('credential-preserved', '服务商沿用这台电脑上已保存的 API Key。')
        const missingHeaders = missingHeaderCount(provider.headers, sameAddress ? previous?.headers : undefined)
        if (missingHeaders > 0) note('credential-missing', `服务商有 ${missingHeaders} 项请求头需要在这台电脑上填写。`)
      } catch (error) {
        result.failed.push({ category: 'modelProviders', sourceId: provider.sourceId, name: provider.name, error: failure(error) })
      }
    }

    for (const server of bundle.mcpServers) {
      const match = matches.mcp.get(server.name) ?? emptyMatch<McpServer>()
      const plan = mcpPlans.get(server.name)
      if (!plan) continue
      if (match.action === 'conflict' && choices.get(entryKey('mcpServers', server.name)) !== 'overwrite') {
        result.skipped.push({ category: 'mcpServers', sourceId: server.name, name: server.name, reason: 'conflict-kept' })
        continue
      }
      try {
        // The file's own enabled flag never turns a server on: a new or changed one waits, disabled,
        // for the user to check it in the MCP settings. Its secrets follow it only where its
        // command, arguments, folder and address are the same.
        const saved = await this.deps.mcp.importServer({ name: server.name, enabled: false, agents: server.agents, transport: plan.transport, incomplete: plan.incomplete })
        mcpNames.add(saved.server.name)
        result.imported.push({ category: 'mcpServers', sourceId: server.name, targetId: saved.server.name, action: match.target ? 'updated' : 'created' })
        if (saved.missing.length) note('credential-missing', `MCP 缺少 ${saved.missing.length} 项本机值，已先停用，请补全后再启用。`)
        else if (match.target && saved.server.enabled) note('credential-preserved', 'MCP 服务器沿用这台电脑上已保存的环境变量或请求头。')
        if (!saved.server.enabled) note('transport-disabled', 'MCP 服务器导入后先停用，请在这台电脑的 MCP 设置里检查并启用。')
      } catch (error) {
        result.failed.push({ category: 'mcpServers', sourceId: server.name, name: server.name, error: failure(error) })
      }
    }

    for (const agent of bundle.agents) {
      const match = matches.agents.get(agent.sourceId) ?? emptyMatch<AgentProfile>()
      const choice = choices.get(entryKey('agents', agent.sourceId))
      if (match.action === 'conflict' && choice !== 'overwrite') {
        result.skipped.push({ category: 'agents', sourceId: agent.sourceId, name: agent.fields.name, reason: 'conflict-kept' })
        if (match.targetId) agentTargets.set(agent.sourceId, match.targetId)
        continue
      }
      const previous = match.target
      try {
        const groupId = previous ? null : this.groupId(agent.groupName)
        const fields = this.agentFields(agent.fields, previous, providerTargets, local, mcpNames, move, note)
        const saved = this.deps.profiles.save(fields, previous?.id ?? agent.sourceId, groupId, { createWithId: previous === null })
        agentTargets.set(agent.sourceId, saved.id)
        if (match.action === 'conflict') kept('agents', agent.sourceId, agent.fields.name, match)
        result.imported.push({ category: 'agents', sourceId: agent.sourceId, targetId: saved.id, action: previous ? 'updated' : 'created' })
        importedAgents.push({ source: agent, targetId: saved.id, fields })
      } catch (error) {
        result.failed.push({ category: 'agents', sourceId: agent.sourceId, name: agent.fields.name, error: failure(error) })
      }
    }

    for (const squad of bundle.squads) {
      const match = matches.squads.get(squad.sourceId) ?? emptyMatch<Squad>()
      const choice = choices.get(entryKey('squads', squad.sourceId))
      if (match.action === 'conflict' && choice !== 'overwrite') {
        result.skipped.push({ category: 'squads', sourceId: squad.sourceId, name: squad.fields.name, reason: 'conflict-kept' })
        if (match.targetId) squadTargets.set(squad.sourceId, match.targetId)
        continue
      }
      try {
        const fields = this.squadFields(squad, agentTargets, providerTargets, local, note)
        const saved = match.target
          ? await this.deps.squads.update(match.target.id, fields)
          : await this.deps.squads.create(fields, squad.sourceId)
        squadTargets.set(squad.sourceId, saved.id)
        if (match.action === 'conflict') kept('squads', squad.sourceId, squad.fields.name, match)
        result.imported.push({ category: 'squads', sourceId: squad.sourceId, targetId: saved.id, action: match.target ? 'updated' : 'created' })
      } catch (error) {
        result.failed.push({ category: 'squads', sourceId: squad.sourceId, name: squad.fields.name, error: failure(error) })
      }
    }

    // Now that every team exists, the agents' callables can name them; each agent was saved with
    // them empty so neither side waits on the other.
    for (const { source, targetId, fields } of importedAgents) {
      const callableProfiles = source.fields.callableProfiles.flatMap((id) => this.dependencyId('agents', agentTargets, local, id) ?? [])
      const callableSquads = source.fields.callableSquads.flatMap((id) => this.dependencyId('squads', squadTargets, local, id) ?? [])
      if (callableProfiles.length !== source.fields.callableProfiles.length) note('dependency-missing', '部分可调用的智能体没有对应条目，已去掉。')
      if (callableSquads.length !== source.fields.callableSquads.length) note('dependency-missing', '部分可调用的团队没有导入，已去掉。')
      if (!source.fields.callableProfiles.length && !source.fields.callableSquads.length) continue
      try {
        this.deps.profiles.save({ ...fields, callableProfiles, callableSquads }, targetId)
      } catch (error) {
        result.failed.push({ category: 'agents', sourceId: source.sourceId, name: source.fields.name, error: failure(error) })
      }
    }

    for (const preset of bundle.discussionPresets) {
      const match = matches.presets.get(preset.sourceId) ?? emptyMatch<DiscussionPreset>()
      const choice = choices.get(entryKey('discussionPresets', preset.sourceId))
      if (match.action === 'conflict' && choice !== 'overwrite') {
        result.skipped.push({ category: 'discussionPresets', sourceId: preset.sourceId, name: preset.fields.name, reason: 'conflict-kept' })
        continue
      }
      try {
        const fields = this.presetFields(preset, agentTargets, providerTargets, local, note)
        const saved = this.deps.presets.save(fields, match.target?.id ?? preset.sourceId, { createWithId: match.target === null })
        if (match.action === 'conflict') kept('discussionPresets', preset.sourceId, preset.fields.name, match)
        result.imported.push({ category: 'discussionPresets', sourceId: preset.sourceId, targetId: saved.id, action: match.target ? 'updated' : 'created' })
      } catch (error) {
        result.failed.push({ category: 'discussionPresets', sourceId: preset.sourceId, name: preset.fields.name, error: failure(error) })
      }
    }

    for (const command of bundle.chatCommands) {
      const plan = commands.get(command.sourceId)
      if (!plan) continue
      const choice = choices.get(entryKey('chatCommands', command.sourceId))
      if (plan.action === 'conflict' && choice !== 'overwrite') {
        result.skipped.push({ category: 'chatCommands', sourceId: command.sourceId, name: command.fields.name, reason: 'conflict-kept' })
        continue
      }
      if (!plan.usable) {
        result.skipped.push({ category: 'chatCommands', sourceId: command.sourceId, name: command.fields.name, reason: 'path-missing' })
        note('path-missing', '聊天命令的项目目录没有映射，已跳过这条命令。')
        continue
      }
      if (plan.keptPath) note('path-missing', '聊天命令的项目目录没有映射，已沿用本机已有的项目目录。')
      try {
        const fields: CommandFieldValues & { id: string } = {
          name: command.fields.name,
          description: command.fields.description,
          prompt: command.fields.prompt,
          projectPath: plan.path,
          id: plan.target?.id ?? command.sourceId
        }
        // The command's own rules still apply to what is written here.
        const saved: SavedChatCommand = this.deps.chatCommands.save(fields, { createWithId: plan.target === null })
        if (plan.action === 'conflict') this.deps.registry.set('chatCommands', command.sourceId, saved.id, saved.name)
        result.imported.push({ category: 'chatCommands', sourceId: command.sourceId, targetId: saved.id, action: plan.target ? 'updated' : 'created' })
      } catch (error) {
        result.failed.push({ category: 'chatCommands', sourceId: command.sourceId, name: command.fields.name, error: failure(error) })
      }
    }

    await this.deps.registry.flush()
    return result
  }

  // Every entry's fate is settled once, against the home as it is before the import writes. A later
  // entry can therefore name an entry this file creates without also seeing it as a conflict, and
  // preview and import cannot disagree about where one entry goes.
  private resolveMatches(bundle: Bundle): Matches {
    return {
      providers: this.matchAll('modelProviders', bundle.modelProviders.map((item) => ({ sourceId: item.sourceId, name: item.name })), this.deps.providers.list(), (item) => item.id, (item) => item.name),
      agents: this.matchAll('agents', bundle.agents.map((item) => ({ sourceId: item.sourceId, name: item.fields.name })), this.deps.profiles.list(), (item) => item.id, (item) => item.name),
      squads: this.matchAll('squads', bundle.squads.map((item) => ({ sourceId: item.sourceId, name: item.fields.name })), this.deps.squads.list(), (item) => item.id, (item) => item.name),
      presets: this.matchAll('discussionPresets', bundle.discussionPresets.map((item) => ({ sourceId: item.sourceId, name: item.fields.name })), this.deps.presets.list(), (item) => item.id, (item) => item.name),
      mcp: this.matchAll('mcpServers', bundle.mcpServers.map((item) => ({ sourceId: item.name, name: item.name })), this.deps.mcp.list(), (item) => item.name, (item) => item.name)
    }
  }

  // The id the file names is the entry itself, ahead of a mapping an older import recorded. Without
  // one, a mapping is used; a different id under the same name is the user's to settle. A name an
  // entry of the same file already holds is a sibling, not a conflict, but only where that entry
  // was found by its own id: two entries may never write the same target.
  private matchAll<T>(
    category: ConfigTransferCategory,
    items: ReadonlyArray<{ sourceId: string; name: string }>,
    all: readonly T[],
    idOf: (item: T) => string,
    nameOf: (item: T) => string
  ): Map<string, Match<T>> {
    const byId = new Map<string, T>(all.map((item) => [idOf(item), item]))
    const claimed = new Map<string, string>()
    const matches = new Map<string, Match<T>>()
    const unresolved: Array<{ sourceId: string; name: string }> = []
    for (const item of items) {
      const direct = byId.get(item.sourceId)
      const entry = direct ? null : this.deps.registry.get(category, item.sourceId)
      const target = direct ?? (entry ? byId.get(entry.targetId) : undefined)
      if (!target) { unresolved.push(item); continue }
      if (claimed.has(idOf(target))) throw new Rejection('config-transfer-target-collision', '配置文件里有多条记录会写入这台电脑上的同一个条目，无法安全导入')
      claimed.set(idOf(target), item.sourceId)
      matches.set(item.sourceId, { action: 'update', target, targetId: idOf(target) })
    }
    for (const item of unresolved) {
      const named = all.find((each) => sameName(nameOf(each), item.name)) ?? null
      const prior = named ? claimed.get(idOf(named)) : undefined
      // Already the target of an entry found by its own id: a sibling from the same file.
      if (!named || prior === idOf(named)) { matches.set(item.sourceId, emptyMatch()); continue }
      if (prior !== undefined) throw new Rejection('config-transfer-target-collision', '配置文件里有多条记录会写入这台电脑上的同一个条目，无法安全导入')
      claimed.set(idOf(named), item.sourceId)
      matches.set(item.sourceId, { action: 'conflict', target: named, targetId: idOf(named) })
    }
    return matches
  }

  private matchOf(matches: Matches, category: ConfigTransferCategory, sourceId: string): Match<unknown> {
    if (category === 'agents') return matches.agents.get(sourceId) ?? emptyMatch()
    if (category === 'squads') return matches.squads.get(sourceId) ?? emptyMatch()
    if (category === 'discussionPresets') return matches.presets.get(sourceId) ?? emptyMatch()
    if (category === 'modelProviders') return matches.providers.get(sourceId) ?? emptyMatch()
    return matches.mcp.get(sourceId) ?? emptyMatch()
  }

  private localIds(): LocalIds {
    return {
      agents: new Set(this.deps.profiles.list().map((item) => item.id)),
      squads: new Set(this.deps.squads.list().map((item) => item.id)),
      presets: new Set(this.deps.presets.list().map((item) => item.id)),
      providers: new Set(this.deps.providers.list().map((item) => item.id)),
      mcp: new Set(this.deps.mcp.list().map((item) => item.name))
    }
  }

  // What a reference becomes in this home: the target an entry imported here names, else the entry
  // this home already has under the original id (even when the file did not carry it), else what an
  // older overwrite mapped it to.
  private dependencyId(category: ConfigTransferCategory, imported: Map<string, string>, local: LocalIds, sourceId: string): string | null {
    const mapped = imported.get(sourceId)
    if (mapped) return mapped
    const ids = category === 'agents' ? local.agents : category === 'squads' ? local.squads : category === 'discussionPresets' ? local.presets : category === 'modelProviders' ? local.providers : local.mcp
    if (ids.has(sourceId)) return sourceId
    const entry = this.deps.registry.get(category, sourceId)
    return entry && ids.has(entry.targetId) ? entry.targetId : null
  }

  private itemsOf(bundle: Bundle, category: ConfigTransferCategory): Array<{ sourceId: string; name: string }> {
    if (category === 'agents') return bundle.agents.map((item) => ({ sourceId: item.sourceId, name: item.fields.name }))
    if (category === 'squads') return bundle.squads.map((item) => ({ sourceId: item.sourceId, name: item.fields.name }))
    if (category === 'discussionPresets') return bundle.discussionPresets.map((item) => ({ sourceId: item.sourceId, name: item.fields.name }))
    if (category === 'modelProviders') return bundle.modelProviders.map((item) => ({ sourceId: item.sourceId, name: item.name }))
    return bundle.mcpServers.map((item) => ({ sourceId: item.name, name: item.name }))
  }

  // A chat command is one entry per name and project, global being its own project. A file's command
  // matches its own id, or the entry a previous import made for it; a same name in the same local
  // project is a conflict, a name in another project is another command.
  private planCommands(bundle: Bundle, mappings: Map<string, string>): Map<string, CommandPlan> {
    const local = this.projectPaths()
    const saved = this.deps.chatCommands.list()
    const byId = new Map(saved.map((item) => [item.id, item]))
    const byScope = new Map(saved.map((item) => [configTransferCommandKey(item.name, item.projectPath), item]))
    const plan = new Map<string, CommandPlan>()
    const claimedScopes = new Map<string, string>()
    const claimedTargets = new Map<string, string>()
    for (const command of bundle.chatCommands) {
      const { sourceId, fields: { name, projectPath } } = command
      const entry = this.deps.registry.get('chatCommands', sourceId)
      const mapped = entry?.category === 'chatCommands' ? byId.get(entry.targetId) : undefined
      const target = byId.get(sourceId) ?? mapped ?? null
      const chosen = projectPath === null ? null : mappings.get(projectPath) ?? (local.has(projectPath) ? projectPath : null)
      const keptPath = projectPath !== null && chosen === null && Boolean(target?.projectPath)
      const path = keptPath ? target?.projectPath ?? null : chosen
      const usable = projectPath === null || path !== null
      const scope = configTransferCommandKey(name, path)
      const natural = usable ? byScope.get(scope) : undefined
      const action: ConfigTransferAction = target ? 'update' : natural ? 'conflict' : 'create'
      const item: CommandPlan = { action, target: target ?? natural ?? null, path, usable, keptPath, collision: Boolean(target && natural && natural.id !== target.id) }
      plan.set(sourceId, item)
      if (!usable) continue
      const claim = (table: Map<string, string>, key: string) => {
        const prior = table.get(key)
        const other = prior ? plan.get(prior) : undefined
        if (other) {
          other.collision = true
          item.collision = true
        } else {
          table.set(key, sourceId)
        }
      }
      claim(claimedScopes, scope)
      if (item.target) claim(claimedTargets, item.target.id)
    }
    return plan
  }

  // A server's name is its identity, so a same name is found as an update; one that runs elsewhere
  // here becomes a conflict instead, kept unless the user chooses the file's.
  private planMcpServers(bundle: Bundle, matches: Matches, mappings: Map<string, string>): Map<string, McpPlan> {
    const plans = new Map(bundle.mcpServers.map((server) => [server.name, this.planMcp(server, matches.mcp.get(server.name)?.target ?? null, mappings)]))
    for (const [name, plan] of plans) {
      const match = matches.mcp.get(name)
      if (plan.moved && match?.target) matches.mcp.set(name, { ...match, action: 'conflict' })
    }
    return plans
  }

  private planMcp(server: ConfigTransferMcpServer, target: McpServer | null, mappings: Map<string, string>): McpPlan {
    let transport = server.transport
    let incomplete = false
    if (transport.type === 'stdio' && transport.cwd !== null) {
      const resolved = mappings.get(transport.cwd)
      const targetCwd = target?.transport.type === 'stdio' ? target.transport.cwd : null
      const sameCommand = target?.transport.type === 'stdio' && target.transport.command === transport.command && sameArgs(target.transport.args, transport.args)
      if (resolved) transport = { ...transport, cwd: resolved }
      // An existing folder this computer already uses stands rather than becoming none.
      else if (targetCwd && sameCommand) transport = { ...transport, cwd: targetCwd }
      // Dropping the folder a file names is a change of destination: this home's secrets were saved
      // for wherever it ran and do not follow.
      else { transport = { ...transport, cwd: null }; incomplete = true }
    }
    if (transport.type === 'http') transport = { ...transport, url: withoutUserinfo(transport.url) }
    // An address this home cannot reach is reported by the import itself, one server at a time.
    let enabled = false
    let moved = target !== null
    try {
      const plan = this.deps.mcp.planImport({ name: server.name, enabled: false, agents: server.agents, transport, incomplete })
      enabled = plan.enabled
      moved = plan.moved
    } catch { /* the import reports it */ }
    return { transport, incomplete, enabled, moved }
  }

  private itemNotes(category: ConfigTransferCategory, bundle: Bundle, sourceId: string, match: Match<unknown>, mcp: McpPlan | null): ConfigTransferNote[] {
    const notes: ConfigTransferNote[] = []
    if (category === 'agents') {
      const agent = bundle.agents.find((entry) => entry.sourceId === sourceId)
      if (!agent) return notes
      const permissions = agent.fields
      if (agentMode(permissions) === 'bypass') notes.push({ code: 'permission-change', message: '导入此配置后，智能体将设为「完全访问」，可无需逐次确认执行操作。' })
      if (delegatesUnattended(permissions)) notes.push({ code: 'permission-change', message: '导入此配置后，智能体将允许无人值守委派。' })
      if (savesMemoryDirectly(permissions)) notes.push({ code: 'permission-change', message: '导入此配置后，智能体可直接写入记忆，无需用户确认。' })
      notes.push({ code: 'unsupported', message: '技能引用不会随智能体导入，需要在这台电脑上重新选择。' })
      if (agent.fields.projectPaths?.length) notes.push({ code: 'path-missing', message: '项目目录可以在这台电脑上重新选择；没有映射也没有本机目录时会去掉项目目录。' })
    }
    if (category === 'modelProviders') {
      const provider = bundle.modelProviders.find((entry) => entry.sourceId === sourceId)
      if (!provider) return notes
      const target = match.targetId ? this.deps.providers.list().find((entry) => entry.id === match.targetId) ?? null : null
      const sameAddress = target !== null && addressesOf(target) === addressesOf(provider)
      const missing = missingHeaderCount(provider.headers, sameAddress ? target?.headers : undefined)
      if (missing) notes.push({ code: 'credential-missing', message: `有 ${missing} 项请求头只带名称，值要在这台电脑上填写。` })
      if (target?.hasKey && sameAddress) notes.push({ code: 'credential-preserved', message: '沿用这台电脑上已保存的 API Key。' })
      else if (target && !sameAddress) notes.push({ code: 'credential-missing', message: '服务商的地址变了，导入后要在这台电脑上重新填写 API Key。' })
      else notes.push({ code: 'credential-missing', message: 'API Key 不会随配置文件过来，导入后要在这台电脑上填写。' })
    }
    if (category === 'mcpServers') {
      const server = bundle.mcpServers.find((entry) => entry.name === sourceId)
      if (!server) return notes
      const keys = server.transport.type === 'stdio' ? server.transport.envKeys : server.transport.headerKeys
      if (keys.length) notes.push({ code: 'credential-missing', message: `有 ${keys.length} 项环境变量或请求头的值不会随配置文件过来。` })
      const local = match.action === 'conflict' ? this.deps.mcp.list().find((entry) => entry.name === server.name) ?? null : null
      if (local) {
        const saved = local.transport.type === 'stdio' ? local.transport.envKeys.length : local.transport.headerKeys.length
        notes.push({ code: 'conflict', message: saved ? `本机的同名服务器命令、参数、目录或地址不同；选择覆盖会清除这台电脑上已保存的 ${saved} 项值，并先停用。` : '本机的同名服务器命令、参数、目录或地址不同；选择覆盖会改成文件里的设置，并先停用。' })
      }
      if (mcp && !mcp.enabled) notes.push({ code: 'transport-disabled', message: '导入后会先停用，请在这台电脑的 MCP 设置里检查并启用。' })
      if (server.transport.type === 'stdio' && server.transport.cwd) notes.push({ code: 'path-missing', message: '工作目录可以在这台电脑上重新选择；没有映射时会沿用本机已有的目录，否则改为不指定并先停用。' })
    }
    if (category === 'squads' || category === 'discussionPresets') {
      const entry = bundle[category].find((each) => each.sourceId === sourceId)
      const fullAccess = entry?.fields.members.filter((member) => (member.permissionMode === 'bypass' || member.permissionMode === 'fullAccess' || member.permissionMode === 'danger-full-access')).length ?? 0
      if (fullAccess > 0) notes.push({ code: 'permission-change', message: `导入此配置后，${fullAccess} 名成员的权限模式将设为「完全访问」。` })
      notes.push({ code: 'dependency-missing', message: '成员的智能体和服务商会对应到本机的条目；找不到的会留空。' })
    }
    return notes
  }

  // What the file's structure says stays on this computer; said once for the whole import.
  private staticNotes(bundle: Bundle): ConfigTransferNote[] {
    const notes: ConfigTransferNote[] = []
    if (bundle.modelProviders.length) notes.push({ code: 'credential-missing', message: 'API Key 和请求头的值留在原来的电脑上；地址没变的同名服务商会沿用本机已有的值。' })
    if (bundle.mcpServers.length) notes.push({ code: 'credential-missing', message: 'MCP 的环境变量和请求头的值留在原来的电脑上；命令或地址没变的同名服务器会沿用本机已有的值。' })
    return notes
  }

  private pathsOf(bundle: Bundle, matches: Matches): ConfigTransferPreview['paths'] {
    const paths: ConfigTransferPreview['paths'] = []
    const projects = this.projectPaths()
    const add = (path: string, kind: 'project' | 'working-directory', category: ConfigTransferCategory, sourceId: string, ownerName: string) => {
      if (paths.some((entry) => entry.path === path && entry.category === category && entry.sourceId === sourceId)) return
      const target = category === 'mcpServers' ? matches.mcp.get(sourceId)?.target ?? null : null
      const known = category === 'mcpServers'
        ? target?.transport.type === 'stdio' && target.transport.cwd === path
        : projects.has(path)
      const blankEffect = category === 'chatCommands'
        ? '留空时会使用适用的本机项目。没有可用项目时会跳过。'
        : category === 'mcpServers'
          ? '留空时会沿用适用的本机工作目录。没有可用目录时会先停用。'
          : '留空时这个项目目录不会导入；已有的智能体可能保留本机路径。'
      paths.push({ path, kind, category, sourceId, ownerName, known, blankEffect })
    }
    for (const agent of bundle.agents) for (const path of agent.fields.projectPaths ?? []) add(path, 'project', 'agents', agent.sourceId, agent.fields.name)
    for (const command of bundle.chatCommands) if (command.fields.projectPath) add(command.fields.projectPath, 'project', 'chatCommands', command.sourceId, command.fields.name)
    for (const server of bundle.mcpServers) if (server.transport.type === 'stdio' && server.transport.cwd) add(server.transport.cwd, 'working-directory', 'mcpServers', server.name, server.name)
    return paths
  }

  private groupId(name: string | null): string | null {
    if (!name) return null
    const existing = this.deps.profiles.groups().find((group) => group.name.trim().toLowerCase() === name.trim().toLowerCase())
    return existing?.id ?? this.deps.profiles.saveGroup(name).id
  }

  private agentFields(source: ConfigTransferAgentFields, previous: AgentProfile | null, providers: Map<string, string>, local: LocalIds, mcpNames: Set<string>, move: (path: string) => string | null, note: (code: ConfigTransferNote['code'], message: string) => void): AgentFields {
    let modelProvider = source.modelProvider
    if (modelProvider) {
      const resolved = this.dependencyId('modelProviders', providers, local, modelProvider)
      if (resolved) modelProvider = resolved
      else { modelProvider = null; note('dependency-missing', '智能体的服务商没有对应条目，已改为自带账号。') }
    }
    let mcpServers = source.mcpServers
    if (mcpServers?.length) {
      const kept = mcpServers.filter((name) => mcpNames.has(name))
      if (kept.length !== mcpServers.length) note('dependency-missing', '智能体引用的部分 MCP 没有对应条目，已去掉。')
      mcpServers = kept
    }
    let projectPaths = source.projectPaths
    if (projectPaths?.length) {
      const kept = projectPaths.flatMap((path) => { const target = move(path); return target ? [target] : [] })
      if (kept.length !== projectPaths.length && kept.length === 0 && previous?.projectPaths?.length) {
        // None of the file's folders is usable here, so an update keeps the folders this computer
        // already has rather than wiping them because a path could not be mapped.
        projectPaths = previous.projectPaths
        note('path-missing', '智能体的项目目录没有映射，已保留这台电脑上已有的项目目录。')
      } else {
        if (kept.length !== projectPaths.length) note('path-missing', '智能体的部分项目目录没有映射，已去掉。')
        projectPaths = kept
      }
    }
    return {
      ...source,
      // Skills name this home's repositories; an update keeps the ones it already chose.
      skills: previous?.skills ?? null,
      modelProvider,
      mcpServers,
      callableProfiles: [],
      callableSquads: [],
      ...(projectPaths !== undefined ? { projectPaths } : {})
    }
  }

  private squadFields(squad: ConfigTransferSquad, agents: Map<string, string>, providers: Map<string, string>, local: LocalIds, note: (code: ConfigTransferNote['code'], message: string) => void): SquadFieldValues {
    const members = squad.fields.members.map((member) => {
      const profileId = member.profileId ? this.dependencyId('agents', agents, local, member.profileId) : undefined
      if (member.profileId && !profileId) note('dependency-missing', '团队的成员没有对应智能体，已改为独立成员。')
      const modelProvider = member.modelProvider ? this.dependencyId('modelProviders', providers, local, member.modelProvider) : undefined
      if (member.modelProvider && !modelProvider) note('dependency-missing', '团队成员的服务商没有对应条目，已改为自带账号。')
      return {
        id: member.id,
        name: member.name,
        agent: member.agent,
        ...(profileId ? { profileId } : {}),
        ...(modelProvider ? { modelProvider } : {}),
        model: member.model,
        effort: member.effort,
        role: member.role,
        capability: member.capability,
        ...(member.permissionMode !== undefined ? { permissionMode: member.permissionMode } : {})
      }
    })
    return {
      name: squad.fields.name,
      description: squad.fields.description,
      instructions: squad.fields.instructions,
      members,
      leaderId: squad.fields.leaderId
    }
  }

  private presetFields(preset: ConfigTransferDiscussionPreset, agents: Map<string, string>, providers: Map<string, string>, local: LocalIds, note: (code: ConfigTransferNote['code'], message: string) => void): PresetFieldValues {
    return {
      ...preset.fields,
      members: preset.fields.members.map((member) => {
        const profileId = member.profileId ? this.dependencyId('agents', agents, local, member.profileId) : undefined
        if (member.profileId && !profileId) note('dependency-missing', '群聊配置的成员没有对应智能体，已改为独立成员。')
        const modelProvider = member.modelProvider ? this.dependencyId('modelProviders', providers, local, member.modelProvider) : undefined
        if (member.modelProvider && !modelProvider) note('dependency-missing', '群聊配置的成员服务商没有对应条目，已改为自带账号。')
        return {
          agent: member.agent,
          name: member.name,
          role: member.role,
          ...(profileId ? { profileId } : {}),
          ...(modelProvider ? { modelProvider } : {}),
          ...(member.model !== undefined ? { model: member.model } : {}),
          ...(member.effort !== undefined ? { effort: member.effort } : {}),
          ...(member.permissionMode !== undefined ? { permissionMode: member.permissionMode } : {})
        }
      })
    }
  }
}

function agentExportFields(profile: AgentProfile): ConfigTransferAgentFields {
  const { skills: _skills, ...fields } = AgentProfileFields.parse(profile)
  return fields
}

function squadExportFields(squad: Squad): z.infer<typeof SquadFields> {
  const parsed = SquadFields.parse(squad)
  return {
    ...parsed,
    // A resolved member may carry a snapshot of its agent; the file keeps the reference instead.
    members: parsed.members.map(({ profile: _profile, ...member }) => member)
  }
}

function serverExportFields(server: McpServer): ConfigTransferMcpServer {
  return {
    name: server.name,
    enabled: server.enabled,
    agents: server.agents,
    transport: server.transport.type === 'http'
      ? { ...server.transport, url: withoutUserinfo(server.transport.url) }
      : server.transport
  }
}

// The user may have put a credential in an address; the rest of the address is what the other
// computer needs, so only the userinfo is dropped.
function withoutUserinfo(text: string): string {
  try {
    const url = new URL(text)
    url.username = ''
    url.password = ''
    return url.href
  } catch {
    return text
  }
}

function addressesOf(provider: Pick<ModelProvider, 'anthropic' | 'openai' | 'gemini'>): string {
  return JSON.stringify([provider.anthropic?.baseUrl ?? null, provider.openai?.chatUrl ?? null, provider.openai?.responsesUrl ?? null, provider.gemini?.baseUrl ?? null])
}

// Values are kept only where they were saved to go; a new or moved destination gets none.
function providerInput(provider: ConfigTransferModelProvider, id: string | null, previous: ModelProvider | null): ModelProviderInput {
  return {
    id,
    name: provider.name,
    preset: provider.preset,
    anthropic: provider.anthropic,
    openai: provider.openai,
    gemini: provider.gemini,
    models: provider.models,
    defaultModel: provider.defaultModel,
    smallModel: provider.smallModel,
    agents: provider.agents,
    apiKey: null,
    // Left out keeps this home's headers; cleared where the address changed. Names travel only.
    headers: previous ? undefined : {},
    smallJobs: provider.smallJobs,
    newApiThreshold: provider.newApiThreshold
  }
}

function sameArgs(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((arg, index) => arg === right[index])
}

function missingHeaderCount(names: readonly string[], headers: Record<string, string> | null | undefined): number {
  const local = new Set(Object.keys(headers ?? {}).map((name) => name.toLowerCase()))
  return names.filter((name) => !local.has(name.toLowerCase())).length
}
