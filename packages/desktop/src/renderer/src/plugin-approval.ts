import { RpcError, PluginWidenedRefusal, type PinnedPluginEntry, type PluginApproval, type PluginInfo, type PluginInspection } from '@antumi/protocol'

const WIDENED = 'plugin-access-widened'

// A package as plugins.inspect or inspectVersion read it, named as what the user is shown.
export function inspectionApproval(inspection: PluginInspection): PluginApproval {
  return {
    id: inspection.id, version: inspection.version, access: inspection.access ?? null, code: inspection.code,
    ...(inspection.sha256 ? { sha256: inspection.sha256 } : {}),
    ...(inspection.added ? { added: inspection.added } : {})
  }
}

// A scanned release: its hash holds every byte to what the market showed.
export function marketApproval(entry: PinnedPluginEntry): PluginApproval {
  return { id: entry.id, version: entry.version, sha256: entry.sha256, access: entry.access, code: entry.code }
}

// The update the row shows, with what it was said to add; none when no version is known yet.
export function updateApproval(plugin: PluginInfo): PluginApproval | undefined {
  const update = plugin.update
  if (update?.availability !== 'available' || !update.latestVersion) return undefined
  return { id: plugin.id, version: update.latestVersion, ...(update.accessAdded ? { added: update.accessAdded } : {}) }
}

// Calls with what the user was shown. When core finds the version adds more than that, it says
// exactly what: ask about it, and call again with it as the approval. A core before approvals names
// nothing (refusal null) and takes acceptAccess instead. Null: the user declined.
export async function withApproval(
  id: string,
  approval: PluginApproval | undefined,
  call: (approval: PluginApproval | undefined, acceptAccess: boolean) => Promise<PluginInfo>,
  ask: (refusal: PluginWidenedRefusal | null) => Promise<boolean>
): Promise<PluginInfo | null> {
  let shown = approval
  let accepted = Boolean(approval?.added)
  // A package that changed again is asked about again, a few times at most.
  for (let attempt = 0; ; attempt++) {
    try {
      return await call(shown, accepted)
    } catch (error) {
      if (!(error instanceof RpcError) || error.reason !== WIDENED || attempt >= 2) throw error
      const parsed = PluginWidenedRefusal.safeParse(error.payload)
      const refusal = parsed.success ? parsed.data : null
      if (!await ask(refusal)) return null
      if (refusal) shown = { ...shown, id, version: refusal.version, added: refusal.added }
      accepted = true
    }
  }
}
