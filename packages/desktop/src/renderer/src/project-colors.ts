import { PROJECT_COLORS, normalizeProjectColors, projectColorKey, sameProjectColors, type ProjectColor } from '@antumi/protocol'
import { useCore } from './core-store'
import { setPreference, usePreferences } from './preferences'

export { PROJECT_COLORS, defaultProjectColor, normalizeProjectColors, projectColor, projectColorKey, sameProjectColors, type ProjectColor } from '@antumi/protocol'

export function setProjectColor(path: string, value: ProjectColor | 'default' | string): void {
  const key = projectColorKey(path)
  if (!key) return
  const next = { ...usePreferences.getState().projectColors }
  const color = PROJECT_COLORS.find((entry) => entry === value)
  if (color) next[key] = color
  else delete next[key]
  setPreference('projectColors', normalizeProjectColors(next))
}

// Mirrors project colours between desktop preferences and core so phones and other windows show the
// same colours. Uses a single in-flight latest-wins queue per connection so rapid toggles (such as
// default -> purple -> default) never drop the final state or race disk writes in core.
export function startProjectColorsMirror(): () => void {
  let syncedRpc: unknown = null
  let lastRemote: Record<string, ProjectColor> | null = null
  let inFlightRpc: unknown = null
  let failed: { rpc: unknown; key: string } | null = null
  let dirtyLocal = false

  const flush = () => {
    const { rpc, chatSettings } = useCore.getState()
    if (!rpc || !rpc.features.includes('project-colors') || !chatSettings?.projectColors) return
    if (syncedRpc !== rpc || inFlightRpc === rpc) return
    const local = normalizeProjectColors(usePreferences.getState().projectColors)
    const remote = lastRemote ?? normalizeProjectColors(chatSettings.projectColors)
    if (sameProjectColors(local, remote)) {
      dirtyLocal = false
      failed = null
      return
    }
    const key = JSON.stringify(local)
    if (failed?.rpc === rpc && failed.key === key) return
    inFlightRpc = rpc
    failed = null
    rpc.call('system.setChatSettings', { projectColors: local }).then(
      (settings) => {
        if (useCore.getState().rpc !== rpc) return
        lastRemote = normalizeProjectColors(settings.projectColors ?? {})
        useCore.setState({ chatSettings: settings })
      },
      () => {
        // Wait for the next preference or connection change instead of retrying in a loop.
        failed = { rpc, key }
      }
    ).finally(() => {
      if (inFlightRpc === rpc) inFlightRpc = null
      const current = useCore.getState()
      if (current.rpc !== rpc) return
      const nowLocal = normalizeProjectColors(usePreferences.getState().projectColors)
      const nowRemote = lastRemote ?? normalizeProjectColors(current.chatSettings?.projectColors ?? {})
      if (sameProjectColors(nowLocal, nowRemote)) {
        dirtyLocal = false
      } else if (!failed || failed.rpc !== rpc || failed.key !== JSON.stringify(nowLocal)) {
        flush()
      }
    })
  }

  const handleCore = () => {
    const { rpc, chatSettings } = useCore.getState()
    if (!rpc || !rpc.features.includes('project-colors') || !chatSettings?.projectColors) {
      if (!rpc) {
        inFlightRpc = null
        failed = null
      }
      return
    }
    const remote = normalizeProjectColors(chatSettings.projectColors)
    const local = normalizeProjectColors(usePreferences.getState().projectColors)
    if (syncedRpc !== rpc) {
      const hadSyncedBefore = syncedRpc !== null
      syncedRpc = rpc
      lastRemote = remote
      inFlightRpc = null
      failed = null
      if (sameProjectColors(local, remote)) {
        dirtyLocal = false
        return
      }
      if (hadSyncedBefore && dirtyLocal) {
        // Local edits (including clearing back to default) made while disconnected win on reconnect.
        flush()
        return
      }
      const merged = normalizeProjectColors({ ...remote, ...local })
      if (!sameProjectColors(local, merged)) setPreference('projectColors', merged)
      if (!sameProjectColors(remote, merged)) flush()
      return
    }
    if (inFlightRpc !== rpc && lastRemote !== null && !sameProjectColors(remote, lastRemote)) {
      lastRemote = remote
      if (!sameProjectColors(local, remote)) {
        dirtyLocal = false
        setPreference('projectColors', remote)
      }
      return
    }
    lastRemote = remote
  }

  const offCore = useCore.subscribe((state, prev) => {
    if (state.rpc === prev.rpc && state.chatSettings?.projectColors === prev.chatSettings?.projectColors) return
    handleCore()
  })
  const offPreferences = usePreferences.subscribe((state, prev) => {
    if (state.projectColors === prev.projectColors) return
    failed = null
    const { rpc, chatSettings } = useCore.getState()
    if (!rpc || !rpc.features.includes('project-colors') || !chatSettings?.projectColors) {
      dirtyLocal = true
      return
    }
    if (syncedRpc !== rpc) {
      dirtyLocal = true
      handleCore()
      return
    }
    if (inFlightRpc === rpc) {
      dirtyLocal = true
      return
    }
    const local = normalizeProjectColors(state.projectColors)
    const remote = lastRemote ?? normalizeProjectColors(chatSettings.projectColors)
    if (sameProjectColors(local, remote)) {
      dirtyLocal = false
      return
    }
    dirtyLocal = true
    flush()
  })
  handleCore()
  return () => {
    offCore()
    offPreferences()
  }
}
