import { z } from 'zod'
import { AgentProfileFields } from './agent-profile'
import { ChatCommandFields } from './chat-commands'
import { DiscussionPresetFields } from './discussion-preset'
import { McpServer } from './mcp'
import { ModelProvider, ModelProviderId, PROVIDER_HEADER_LIMIT } from './model-provider'
import { SquadFields } from './squad'

// A file the user carries between two Antumi homes. It carries the settings the user typed, under
// the ids they were saved with: credentials (API keys, MCP environment and header values, provider
// header values) stay on the machine they were entered on and are re-entered where they are missing.
// Free text such as descriptions, instructions, roles and prompts is carried because it is the
// configuration the user wants on the other computer; the export says the file holds it.
export const CONFIG_TRANSFER_SCHEMA_VERSION = 1
export const CONFIG_TRANSFER_KIND = 'antumi-config'
export const CONFIG_TRANSFER_LIMIT = 500
export const CONFIG_TRANSFER_PATH_LENGTH = 4096
export const CONFIG_TRANSFER_PATH_LIMIT = 2000
// The file ceiling a desktop kept before it could ask the core what the wire accepts: an older
// core takes no larger request, so a new desktop keeps refusing early instead of letting the
// frame die on the wire with an opaque close.
export const CONFIG_TRANSFER_LEGACY_FILE_BYTES = 2 * 1024 * 1024

// How a home compares two names as one entry: trimmed and case-insensitive, as the stores do. A chat
// command is scoped by its project, so the same name in another project is another entry.
export const configTransferNameKey = (name: string) => name.trim().toLowerCase()
export const configTransferCommandKey = (name: string, projectPath: string | null) =>
  `${name.toLowerCase()}\u0000${projectPath ?? ''}`

export const CONFIG_TRANSFER_CATEGORIES = ['agents', 'squads', 'discussionPresets', 'chatCommands', 'modelProviders', 'mcpServers'] as const
export const ConfigTransferCategory = z.enum(CONFIG_TRANSFER_CATEGORIES)
export type ConfigTransferCategory = z.infer<typeof ConfigTransferCategory>

// Skills name repositories this home installed, so they stay here and an import keeps the ones this
// home already chose.
export const ConfigTransferAgentFields = AgentProfileFields.omit({ skills: true })
export type ConfigTransferAgentFields = z.infer<typeof ConfigTransferAgentFields>

// groupName: the group it is filed under by name; group ids are the exporting home's own.
export const ConfigTransferAgent = z.object({
  sourceId: z.string().uuid(),
  groupName: z.string().trim().min(1).max(60).nullable().default(null),
  fields: ConfigTransferAgentFields
})
export type ConfigTransferAgent = z.infer<typeof ConfigTransferAgent>

export const ConfigTransferSquad = z.object({ sourceId: z.string().uuid(), fields: SquadFields })
export type ConfigTransferSquad = z.infer<typeof ConfigTransferSquad>

export const ConfigTransferDiscussionPreset = z.object({ sourceId: z.string().uuid(), fields: DiscussionPresetFields })
export type ConfigTransferDiscussionPreset = z.infer<typeof ConfigTransferDiscussionPreset>

export const ConfigTransferChatCommand = z.object({ sourceId: z.string().uuid(), fields: ChatCommandFields })
export type ConfigTransferChatCommand = z.infer<typeof ConfigTransferChatCommand>

// A provider as its settings read, with its addresses and model labels. Never its key, and its
// custom request headers travel by name only: the values are treated as credentials.
export const ConfigTransferModelProviderFields = ModelProvider.omit({
  id: true, hasKey: true, revision: true, createdAt: true, updatedAt: true, planUsage: true, newApiQuota: true, headers: true
}).extend({
  headers: z.array(z.string().trim().min(1).max(100)).max(PROVIDER_HEADER_LIMIT).default([])
})
export type ConfigTransferModelProviderFields = z.infer<typeof ConfigTransferModelProviderFields>

export const ConfigTransferModelProvider = ConfigTransferModelProviderFields.extend({ sourceId: ModelProviderId })
export type ConfigTransferModelProvider = z.infer<typeof ConfigTransferModelProvider>

// A server as its settings read: command, arguments, working directory and address travel; the
// env and header values never do. Its name is its identity in both homes.
export const ConfigTransferMcpServer = McpServer.omit({ createdAt: true, updatedAt: true })
export type ConfigTransferMcpServer = z.infer<typeof ConfigTransferMcpServer>

export const CONFIG_TRANSFER_NOTE_CODES = ['credential-missing', 'credential-preserved', 'dependency-missing', 'detail', 'needs-completion', 'path-missing', 'secret-excluded', 'transport-disabled', 'unsupported', 'conflict', 'path-conflict', 'permission-change'] as const
export const ConfigTransferNote = z.object({
  code: z.enum(CONFIG_TRANSFER_NOTE_CODES),
  message: z.string().min(1).max(500)
})
export type ConfigTransferNote = z.infer<typeof ConfigTransferNote>

// Two entries of a category that a home would match as one target make the import's action depend on
// the order they happen to be written in; such a file is refused rather than half-applied. The issue
// names only the category, never an entry's values.
const checkUnique = <T>(items: readonly T[], key: (item: T) => string, ctx: z.RefinementCtx, path: (string | number)[]): void => {
  const seen = new Set<string>()
  for (const item of items) {
    const value = key(item)
    if (seen.has(value)) {
      ctx.addIssue({ code: 'custom', message: 'entries must be unique', params: { reason: 'config-transfer-duplicate' }, path })
      return
    }
    seen.add(value)
  }
}

export const ConfigTransferBundle = z.object({
  schemaVersion: z.literal(CONFIG_TRANSFER_SCHEMA_VERSION),
  kind: z.literal(CONFIG_TRANSFER_KIND),
  createdAt: z.number(),
  source: z.object({ appVersion: z.string().max(40).optional(), platform: z.string().max(40).optional() }).optional(),
  agents: z.array(ConfigTransferAgent).max(CONFIG_TRANSFER_LIMIT).default([]),
  squads: z.array(ConfigTransferSquad).max(CONFIG_TRANSFER_LIMIT).default([]),
  discussionPresets: z.array(ConfigTransferDiscussionPreset).max(CONFIG_TRANSFER_LIMIT).default([]),
  chatCommands: z.array(ConfigTransferChatCommand).max(CONFIG_TRANSFER_LIMIT).default([]),
  modelProviders: z.array(ConfigTransferModelProvider).max(CONFIG_TRANSFER_LIMIT).default([]),
  mcpServers: z.array(ConfigTransferMcpServer).max(CONFIG_TRANSFER_LIMIT).default([]),
  // What the exporter left out and why, for a person reading the file.
  notes: z.array(ConfigTransferNote).max(500).default([])
}).strict().superRefine((bundle, ctx) => {
  checkUnique(bundle.agents, (agent) => agent.sourceId, ctx, ['agents'])
  checkUnique(bundle.agents, (agent) => configTransferNameKey(agent.fields.name), ctx, ['agents'])
  checkUnique(bundle.squads, (squad) => squad.sourceId, ctx, ['squads'])
  checkUnique(bundle.discussionPresets, (preset) => preset.sourceId, ctx, ['discussionPresets'])
  checkUnique(bundle.discussionPresets, (preset) => configTransferNameKey(preset.fields.name), ctx, ['discussionPresets'])
  checkUnique(bundle.chatCommands, (command) => command.sourceId, ctx, ['chatCommands'])
  // The same name may live in two projects; only one per project would match one target.
  checkUnique(bundle.chatCommands, (command) => configTransferCommandKey(command.fields.name, command.fields.projectPath), ctx, ['chatCommands'])
  checkUnique(bundle.modelProviders, (provider) => provider.sourceId, ctx, ['modelProviders'])
  checkUnique(bundle.mcpServers, (server) => server.name, ctx, ['mcpServers'])
})
export type ConfigTransferBundle = z.infer<typeof ConfigTransferBundle>

export const ConfigTransferAction = z.enum(['create', 'update', 'conflict'])
export type ConfigTransferAction = z.infer<typeof ConfigTransferAction>

export const ConfigTransferPreviewItem = z.object({
  category: ConfigTransferCategory,
  sourceId: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  // update: the same id is already here; conflict: the name is here under another id.
  action: ConfigTransferAction,
  targetId: z.string().max(200).nullable(),
  skipReason: z.literal('path-missing').optional(),
  notes: z.array(ConfigTransferNote).default([])
})
export type ConfigTransferPreviewItem = z.infer<typeof ConfigTransferPreviewItem>

// A folder the file names that this machine may not have: a project a saved agent works in, a chat
// command's project, an MCP server's working directory. Nothing here is looked up on disk: the file
// is untrusted, and a path it names could lead anywhere through a share, a device or a reparse
// point. `known` only says this home already has the exact same path saved.
export const ConfigTransferPath = z.object({
  path: z.string().min(1).max(4096),
  kind: z.enum(['project', 'working-directory']),
  category: ConfigTransferCategory,
  sourceId: z.string().min(1).max(200),
  ownerName: z.string().max(200),
  known: z.boolean().default(false),
  // What leaving the field empty does, said before the user confirms.
  blankEffect: z.string().max(300).optional()
})
export type ConfigTransferPath = z.infer<typeof ConfigTransferPath>

export const ConfigTransferPreview = z.object({
  token: z.string().min(1).max(100),
  schemaVersion: z.number().int(),
  createdAt: z.number(),
  source: z.object({ appVersion: z.string().max(40).optional(), platform: z.string().max(40).optional() }).optional(),
  items: z.array(ConfigTransferPreviewItem),
  paths: z.array(ConfigTransferPath),
  notes: z.array(ConfigTransferNote)
})
export type ConfigTransferPreview = z.infer<typeof ConfigTransferPreview>

export const ConfigTransferConflictChoice = z.enum(['keep', 'overwrite'])
export const ConfigTransferConflictResolution = z.object({
  category: ConfigTransferCategory,
  sourceId: z.string().min(1).max(200),
  choice: ConfigTransferConflictChoice
})
export type ConfigTransferConflictResolution = z.infer<typeof ConfigTransferConflictResolution>

// A target folder the user picked on this computer. A share or device path is refused before it is
// looked up: only a path this home can treat as its own is accepted.
export const unsafeConfigTransferPath = (text: string): boolean => /^[\\/]{2}/.test(text) || text.includes('\0')
export const ConfigTransferPathMapping = z.object({
  from: z.string().min(1).max(CONFIG_TRANSFER_PATH_LENGTH),
  to: z.string().trim().min(1).max(CONFIG_TRANSFER_PATH_LENGTH).refine((path) => !unsafeConfigTransferPath(path), { message: 'choose a local folder' })
})
export type ConfigTransferPathMapping = z.infer<typeof ConfigTransferPathMapping>

export const ConfigTransferPreviewRequest = z.object({
  content: z.string().min(2),
  // The target folders picked so far, so the preview says what would be added, updated or in
  // conflict once they are mapped.
  pathMappings: z.array(ConfigTransferPathMapping).max(CONFIG_TRANSFER_PATH_LIMIT).default([])
})
export type ConfigTransferPreviewRequest = z.infer<typeof ConfigTransferPreviewRequest>

export const ConfigTransferImportRequest = z.object({
  token: z.string().min(1).max(100),
  conflicts: z.array(ConfigTransferConflictResolution).max(2000).default([]),
  pathMappings: z.array(ConfigTransferPathMapping).max(CONFIG_TRANSFER_PATH_LIMIT).default([])
})
export type ConfigTransferImportRequest = z.infer<typeof ConfigTransferImportRequest>

export const ConfigTransferImportResult = z.object({
  imported: z.array(z.object({
    category: ConfigTransferCategory,
    sourceId: z.string().max(200),
    targetId: z.string().max(200),
    action: z.enum(['created', 'updated'])
  })),
  skipped: z.array(z.object({ category: ConfigTransferCategory, sourceId: z.string().max(200), name: z.string().max(200).optional(), reason: z.string().max(200) })),
  failed: z.array(z.object({ category: ConfigTransferCategory, sourceId: z.string().max(200), name: z.string().max(200).optional(), error: z.string().max(500) })),
  notes: z.array(ConfigTransferNote)
})
export type ConfigTransferImportResult = z.infer<typeof ConfigTransferImportResult>
