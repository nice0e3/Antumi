import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  CONFIG_TRANSFER_SCHEMA_VERSION,
  CORE_FEATURES,
  ConfigTransferBundle,
  ConfigTransferImportRequest,
  ConfigTransferPreview,
  ConfigTransferPreviewRequest,
  MOBILE_METHODS
} from './index'

const empty = { schemaVersion: 1, kind: 'antumi-config', createdAt: 1 }
const command = (sourceId: string, name: string, projectPath: string | null = null) => ({
  sourceId,
  fields: { name, description: '', prompt: 'Do it', projectPath }
})
const agent = (sourceId: string, name: string) => ({ sourceId, fields: { name, agent: 'claude' } })

describe('config transfer protocol', () => {
  it('keeps the schema version and refuses a file from another shape', () => {
    expect(ConfigTransferBundle.parse(empty)).toMatchObject({ schemaVersion: 1, agents: [], mcpServers: [] })
    expect(ConfigTransferBundle.safeParse({ ...empty, schemaVersion: 2 }).success).toBe(false)
    expect(ConfigTransferBundle.safeParse({ ...empty, extra: true }).success).toBe(false)
    expect(CONFIG_TRANSFER_SCHEMA_VERSION).toBe(1)
  })

  it('carries a preview token into an import without credentials', () => {
    const preview = ConfigTransferPreview.parse({ token: 't', schemaVersion: 1, createdAt: 1, items: [], paths: [], notes: [] })
    expect(preview.token).toBe('t')
    const request = ConfigTransferImportRequest.parse({ token: preview.token })
    expect(request).toMatchObject({ token: 't', conflicts: [], pathMappings: [] })
  })

  it('defaults absent mappings for clients and refuses shares and device paths as targets', () => {
    expect(ConfigTransferPreviewRequest.parse({ content: '{}' }).pathMappings).toEqual([])
    for (const to of ['//unused.invalid/share', '//?/C:/unused']) {
      const pathMappings = [{ from: '/source', to }]
      expect(ConfigTransferPreviewRequest.safeParse({ content: '{}', pathMappings }).success).toBe(false)
      expect(ConfigTransferImportRequest.safeParse({ token: 't', pathMappings }).success).toBe(false)
    }
  })

  it('refuses two entries a home would match as one target', () => {
    const id = randomUUID()
    // The same source id twice: a repeated import could update one and skip the other.
    expect(ConfigTransferBundle.safeParse({ ...empty, agents: [agent(id, 'Reviewer'), agent(id, 'Dev')] }).success).toBe(false)
    // The same name twice, compared as the stores compare names.
    expect(ConfigTransferBundle.safeParse({ ...empty, agents: [agent(randomUUID(), 'Reviewer'), agent(randomUUID(), ' reviewer ')] }).success).toBe(false)
    // A command's project is part of its identity: the same name in two projects is two commands.
    expect(ConfigTransferBundle.safeParse({ ...empty, chatCommands: [command(randomUUID(), 'review', '/a'), command(randomUUID(), 'review', '/b')] }).success).toBe(true)
    // The same name in one project is one command, however many entries the file holds.
    expect(ConfigTransferBundle.safeParse({ ...empty, chatCommands: [command(randomUUID(), 'review', '/a'), command(randomUUID(), 'Review', '/a')] }).success).toBe(false)
  })

  it('carries the prompt and description the user typed', () => {
    const parsed = ConfigTransferBundle.parse({ ...empty, chatCommands: [command(randomUUID(), 'review')] })
    expect(parsed.chatCommands[0]?.fields).toMatchObject({ prompt: 'Do it', description: '' })
  })

  it('keeps the phone away from the transfer methods', () => {
    for (const method of ['config.export', 'config.previewImport', 'config.import']) expect(Object.keys(MOBILE_METHODS)).not.toContain(method)
  })

  it('is a feature and an RPC a client can find', () => {
    expect(CORE_FEATURES).toContain('config-transfer')
  })
})
