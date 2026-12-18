import type { PluginViewShownNode } from '@antumi/protocol'

type Stat = Extract<PluginViewShownNode, { type: 'stat' }>
export type NodeGroup = { kind: 'stats'; stats: Stat[] } | { kind: 'node'; node: PluginViewShownNode }

// Stats side by side where they follow one another, as tiles: one figure on its own line would
// waste a panel's width, and the plugin has no way to say "in a row".
export function groupNodes(nodes: readonly PluginViewShownNode[]): NodeGroup[] {
  const groups: NodeGroup[] = []
  for (const node of nodes) {
    const last = groups.at(-1)
    if (node.type === 'stat') {
      if (last?.kind === 'stats') last.stats.push(node)
      else groups.push({ kind: 'stats', stats: [node] })
    } else groups.push({ kind: 'node', node })
  }
  return groups
}
