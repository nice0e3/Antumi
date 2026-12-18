import { afterEach, describe, expect, it } from 'vitest'
import { ConfigTransferBundle, createRpcClient, RpcRequest, type ConfigTransferPreviewItem } from '@antumi/protocol'
import { previewCounts } from './ConfigTransferSettings'
import { previewConfigTransfer, useCore } from '../core-store'
import { t } from '../i18n'

const item = (overrides: Partial<ConfigTransferPreviewItem>): ConfigTransferPreviewItem => ({
  category: 'chatCommands',
  sourceId: 'source',
  name: 'review',
  action: 'create',
  targetId: null,
  notes: [],
  ...overrides
})

describe('config transfer preview counts', () => {
  it('counts what the preview would add, update or meet as a conflict', () => {
    const items = [
      item({ sourceId: 'added', name: 'review' }),
      item({ sourceId: 'existing', name: 'status', action: 'update' }),
      item({ sourceId: 'conflict', name: 'summary', action: 'conflict' }),
      item({ sourceId: 'unmapped', name: 'deploy', skipReason: 'path-missing' })
    ]
    expect(previewCounts(items)).toEqual({ create: 1, update: 1, conflict: 1, skip: 1 })
  })

  it('says what the file carries besides dedicated credential values', () => {
    const hint = t('ConfigTransfer.exportHint')
    expect(hint).toContain('不含 API Key')
    expect(hint).toContain('MCP 参数或地址')
  })
})

describe('config transfer import gate', () => {
  function connect(maxFrameBytes?: number) {
    const requests: ReturnType<typeof RpcRequest.parse>[] = []
    const rpc = createRpcClient((frame) => {
      const request = RpcRequest.parse(JSON.parse(frame))
      requests.push(request)
      rpc.receive(JSON.stringify({
        jsonrpc: '2.0', id: request.id,
        result: { token: 'preview', schemaVersion: 1, createdAt: 0, items: [], paths: [], notes: [] }
      }))
    })
    useCore.setState({ rpc: { ...rpc, maxFrameBytes, features: [], close() {}, closed: Promise.resolve() } })
    return requests
  }

  afterEach(() => useCore.setState({ rpc: null, error: null }))

  it('keeps a mapped refresh from disconnecting an older core', async () => {
    const requests = connect()
    const from = '/source/' + 'a'.repeat(100)
    const to = '/target/' + ['b', 'c', 'd'].map((letter) => letter.repeat(140)).join('/')
    const bundle = ConfigTransferBundle.parse({
      kind: 'antumi-config', schemaVersion: 1, createdAt: 0,
      agents: [{ sourceId: '11111111-1111-4111-8111-111111111111', fields: { name: 'Agent', agent: 'codex', projectPaths: [from] } }]
    })
    const content = JSON.stringify(bundle).padEnd(2 * 1024 * 1024, '\t')

    await expect(previewConfigTransfer(content)).resolves.toMatchObject({ token: 'preview' })
    await expect(previewConfigTransfer(content, [{ from, to }])).resolves.toBeNull()
    expect(requests).toHaveLength(1)
    expect(useCore.getState().error).toBe(t('ConfigTransfer.tooLarge'))
  })

  it('checks the announced ceiling using UTF-8 bytes', async () => {
    const requests = connect(400)
    await expect(previewConfigTransfer('x'.repeat(150))).resolves.toMatchObject({ token: 'preview' })
    await expect(previewConfigTransfer('中'.repeat(150))).resolves.toBeNull()
    expect(requests).toHaveLength(1)
  })

  it('keeps the file limit of an older core and allows bigger files on a new core', async () => {
    const content = ' '.repeat(3 * 1024 * 1024)
    const legacyRequests = connect()
    await expect(previewConfigTransfer(content)).resolves.toBeNull()
    expect(legacyRequests).toHaveLength(0)

    const newRequests = connect(64 * 1024 * 1024)
    await expect(previewConfigTransfer(content)).resolves.toMatchObject({ token: 'preview' })
    expect(newRequests).toHaveLength(1)
  })
})
