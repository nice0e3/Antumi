import path from 'node:path'
import { MAX_VISUALIZATION_BYTES, visualizationPath, type VisualizationFile } from '@antumi/protocol'
import { Rejection } from '../../rejection'
import { previewFile, type PreviewRoot } from '../../preview-files'
import { codexDefaultHome } from './codex-account'

export type VisualizationScope = { roots: readonly string[]; threadId: string | null; startedAt: number; home?: string }

function threadDirectory(scope: VisualizationScope): string | null {
  if (!scope.threadId || !/^[a-zA-Z0-9_-]+$/.test(scope.threadId)) return null
  const epoch = /^[0-9a-f]{8}-[0-9a-f]{4}-7/i.test(scope.threadId) ? Number.parseInt(scope.threadId.replaceAll('-', '').slice(0, 12), 16) : scope.startedAt
  const date = new Date(epoch).toISOString().slice(0, 10).replaceAll('-', path.sep)
  return path.join(scope.home ?? codexDefaultHome(), 'visualizations', date, scope.threadId)
}

export function codexPreviewRoot(scope: VisualizationScope): PreviewRoot[] {
  const native = threadDirectory(scope)
  return native ? [{ path: native, anchor: scope.home ?? codexDefaultHome() }] : []
}

export async function readCodexVisualization(scope: VisualizationScope, name: string, extraRoots: readonly PreviewRoot[] = [], exact?: string): Promise<VisualizationFile | null> {
  if (!visualizationPath(name)) throw new Rejection('visualization-path-invalid')
  const native = threadDirectory(scope)
  const file = path.isAbsolute(name) ? name : native && name === path.basename(name) ? path.join(native, name) : null
  if (!file) throw new Rejection('visualization-path-invalid')
  const roots = [...scope.roots.map((root) => ({ path: root })), ...extraRoots, ...codexPreviewRoot(scope)]
  const result = await previewFile(exact ?? file, roots, MAX_VISUALIZATION_BYTES, true, exact)
  if (!result) return null
  try {
    const contents = new TextDecoder('utf-8', { fatal: true }).decode(result.bytes)
    if (contents.includes('\0')) throw new Rejection('visualization-path-invalid')
    return { path: file, contents }
  } catch (error) {
    if (error instanceof Rejection) throw error
    throw new Rejection('visualization-unreadable')
  }
}
