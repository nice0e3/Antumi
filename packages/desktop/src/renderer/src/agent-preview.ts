import { useEffect, useState } from 'react'
import { RpcError, type AgentPreviewRef, type RpcConnection } from '@antumi/protocol'
import { AGENT_PREVIEW_SCHEME } from '../../shared/agent-preview'
import { askConfirm } from './confirm-dialog'
import { perform, useCore } from './core-store'
import { previewUrl, urlPath } from './file-links'
import { t } from './i18n'

const OUTSIDE = 'visualization-outside-workspace'
const HOST = /^[a-f0-9-]{36}$/

export const previewOutside = (error: unknown): boolean => error instanceof RpcError && error.reason === OUTSIDE
export const previewCanRetry = (output: string | null): boolean => Boolean(output?.includes(OUTSIDE))

export async function authorizePreview(reference: AgentPreviewRef): Promise<boolean> {
  const connection = useCore.getState().rpc
  const accepted = await askConfirm({ message: t('ChatPreview.confirmFile', { path: reference.path }), confirm: t('ChatPreview.allowFile') })
  return accepted && connection === useCore.getState().rpc && Boolean(await perform((rpc) => rpc.call('previews.grant', reference)))
}

export type PreviewAccess = { status: 'checking' } | { status: 'blocked' } | { status: 'unavailable' } | { status: 'ready'; url: string; external: boolean }

export function useAgentPreviews(conversationId: string, paths: string[], generation: number) {
  const rpc = useCore((state) => state.rpc)
  const scoped = rpc?.features.includes('scoped-agent-previews') ?? false
  const key = JSON.stringify([conversationId, generation, paths])
  const [result, setResult] = useState<{ key: string; rpc: RpcConnection; files: Map<string, PreviewAccess> }>()
  useEffect(() => {
    if (!scoped || !rpc) return
    const [id, , files]: [string, number, string[]] = JSON.parse(key)
    const hosts = new Set<string>()
    let canceled = false
    const close = (host: string) => { void window.antumi?.agentPreviewRemove?.(host).catch(() => {}) }
    void Promise.all(files.map(async (path): Promise<[string, PreviewAccess]> => {
      const reference = { conversationId: id, path }
      try {
        const { external } = await rpc.call('previews.check', reference)
        if (canceled) return [path, { status: 'unavailable' }]
        const host = await window.antumi?.agentPreviewCreate?.(reference)
        if (typeof host !== 'string' || !HOST.test(host)) return [path, { status: 'unavailable' }]
        if (canceled) close(host)
        else hosts.add(host)
        return [path, { status: 'ready', url: `${AGENT_PREVIEW_SCHEME}://${host}${urlPath(path)}`, external }]
      } catch (error) {
        return [path, { status: previewOutside(error) ? 'blocked' : 'unavailable' }]
      }
    })).then((files) => { if (!canceled) setResult({ key, rpc, files: new Map(files) }) })
    return () => {
      canceled = true
      hosts.forEach(close)
    }
  }, [key, rpc, scoped])
  return (path: string): PreviewAccess => {
    if (!rpc) return { status: 'checking' }
    if (!scoped) return { status: 'ready', url: `${previewUrl(path)}?v=${generation}`, external: false }
    return (result?.rpc === rpc && result.key === key ? result.files.get(path) : undefined) ?? { status: 'checking' }
  }
}
