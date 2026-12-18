import type { AgentCall } from '@antumi/protocol'

// The directories a scoped member may edit, as the caller sees them: from its first project where
// they lie in it, else whole. null for a member that may edit all the caller's.
export function scopeDirs(call: Pick<AgentCall, 'scope'>, projectPaths: readonly string[]): string[] | null {
  if (!call.scope?.length) return null
  const root = projectPaths[0]
  return call.scope.map((dir) => {
    if (!root) return dir
    if (dir === root) return '.'
    const separator = dir.charAt(root.length)
    return dir.startsWith(root) && (separator === '/' || separator === '\\') ? dir.slice(root.length + 1) : dir
  })
}
