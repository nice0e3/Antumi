import { lstat, realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import {
  connectRpc,
  coreUrl,
  normalizeRuleProjectKey,
  type CoreEndpoint,
  type NativeRuleFile
} from '@antumi/protocol'
import {
  NativeRuleTrashRequest,
  type NativeRuleTrashResult
} from '../shared/native-rule-trash'

export type NativeRuleTrashCoreLookup = {
  knownProjects(): Promise<readonly string[]>
  discoverNativeFiles(projectPaths: readonly string[]): Promise<readonly NativeRuleFile[]>
  close(): void
}

export type NativeRuleTrashDeps = {
  isLocalBackend: () => boolean
  connectCore?: () => Promise<NativeRuleTrashCoreLookup | null>
  getCoreEndpoint?: () => Promise<CoreEndpoint | null>
  trashItem: (filePath: string) => Promise<void>
}

async function defaultConnectCore(
  getCoreEndpoint: () => Promise<CoreEndpoint | null>
): Promise<NativeRuleTrashCoreLookup | null> {
  const endpoint = await getCoreEndpoint()
  if (!endpoint) return null
  const rpc = await connectRpc(coreUrl(endpoint))
  return {
    async knownProjects() {
      const [recent, rules] = await Promise.all([
        rpc.call('projects.recent', {}).catch(() => []),
        rpc.call('codingRules.list', {}).catch(() => [])
      ])
      const folders = new Set<string>(recent)
      for (const rule of rules) {
        if (rule.projectPath) folders.add(rule.projectPath)
      }
      return [...folders]
    },
    async discoverNativeFiles(projectPaths) {
      const preview = await rpc.call('codingRules.preview', {
        projectPaths: [...projectPaths],
        agent: 'claude',
        workMode: 'develop',
        allNativeFiles: true
      })
      return preview.nativeFiles
    },
    close() {
      rpc.close()
    }
  }
}

async function addCanonicalKeys(target: Set<string>, folder: string): Promise<void> {
  if (!folder) return
  target.add(normalizeRuleProjectKey(folder))
  const real = await realpath(folder).catch(() => null)
  if (real) target.add(normalizeRuleProjectKey(real))
}

async function filterKnownProjects(
  requested: readonly string[],
  known: readonly string[]
): Promise<string[]> {
  if (requested.length === 0 || known.length === 0) return []
  const allowedKeys = new Set<string>()
  for (const folder of known) {
    await addCanonicalKeys(allowedKeys, folder)
  }
  const verified: string[] = []
  for (const folder of requested) {
    if (!isAbsolute(folder) || folder.includes('\0')) continue
    const rawKey = normalizeRuleProjectKey(folder)
    if (allowedKeys.has(rawKey)) {
      verified.push(folder)
      continue
    }
    const real = await realpath(folder).catch(() => null)
    if (real && allowedKeys.has(normalizeRuleProjectKey(real))) {
      verified.push(folder)
    }
  }
  return verified
}

// Fail-closed handler for moving a discovered native rule file to the OS Recycle Bin / Trash.
// Never trusts renderer-supplied paths or project roots: every candidate must be re-verified
// against core's known projects and authoritative native rule discovery before trashing.
export async function trashNativeRuleFile(
  rawRequest: unknown,
  deps: NativeRuleTrashDeps
): Promise<NativeRuleTrashResult> {
  if (!deps.isLocalBackend()) {
    return { ok: false, reason: 'remote-backend' }
  }
  const parsed = NativeRuleTrashRequest.safeParse(rawRequest)
  if (!parsed.success) {
    return { ok: false, reason: 'invalid-request' }
  }
  const { path: requestedPath, projectPaths } = parsed.data
  if (!isAbsolute(requestedPath) || requestedPath.includes('\0')) {
    return { ok: false, reason: 'invalid-request' }
  }

  let core: NativeRuleTrashCoreLookup | null = null
  try {
    core = deps.connectCore
      ? await deps.connectCore()
      : deps.getCoreEndpoint
        ? await defaultConnectCore(deps.getCoreEndpoint)
        : null
  } catch (error) {
    return {
      ok: false,
      reason: 'core-unavailable',
      detail: error instanceof Error ? error.message : String(error)
    }
  }
  if (!core) {
    return { ok: false, reason: 'core-unavailable' }
  }

  let matched: NativeRuleFile | undefined
  try {
    const targetReal = await realpath(requestedPath).catch(() => null)
    if (!targetReal) return { ok: false, reason: 'not-found' }
    const targetInfo = await stat(targetReal).catch(() => null)
    if (!targetInfo?.isFile()) return { ok: false, reason: 'not-found' }

    const known = await core.knownProjects()
    const verifiedProjects = await filterKnownProjects(projectPaths, known)
    const discovered = await core.discoverNativeFiles(verifiedProjects)

    // Aliases of the same file can be different entries in the Trash.
    matched = discovered.find((candidate) => candidate.path === requestedPath)
    if (!matched || await realpath(matched.path).catch(() => null) !== targetReal) {
      return { ok: false, reason: 'not-found' }
    }
  } catch (error) {
    return {
      ok: false,
      reason: 'core-unavailable',
      detail: error instanceof Error ? error.message : String(error)
    }
  } finally {
    core.close()
  }

  // Verify the authoritative path returned by core is a regular file or symlink (never a directory),
  // then pass core's path (not the raw renderer string) to OS trash so symlinks trash the link itself.
  const entryInfo = await lstat(matched.path).catch(() => null)
  if (!entryInfo || (!entryInfo.isFile() && !entryInfo.isSymbolicLink())) {
    return { ok: false, reason: 'not-found' }
  }

  try {
    await deps.trashItem(matched.path)
    return { ok: true, path: matched.path, displayPath: matched.displayPath }
  } catch (error) {
    return {
      ok: false,
      reason: 'trash-failed',
      detail: error instanceof Error ? error.message : String(error)
    }
  }
}
